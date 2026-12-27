<?php

declare(strict_types=1);

namespace Loopress\Apps;

use Loopress\Apps\Infrastructure\AppManifest;
use Loopress\Apps\Infrastructure\AppStore;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Shared\FileWriteException;
use Loopress\Shared\Filters;
use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\Narrow;
use Loopress\Shared\NotFoundException;
use Loopress\Shared\RestApi\MapsServiceExceptions;
use Loopress\Shared\RestApi\RequiresCodeCapability;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use Loopress\Shared\TooLargeException;
use WP_REST_Request;
use WP_REST_Response;

/**
 * Management endpoint for `lps app list`/`pull`/`push`/`remove`.
 *
 * Push is three steps, on purpose: PUT one asset at a time (bounded request size, resumable,
 * only the files whose hash changed are sent), then one POST /commit that flips the
 * `loopress_apps` option so the front end starts serving the new build atomically. Assets
 * uploaded but never committed are inert (nothing reads them) and get cleaned up by the next
 * commit.
 * @psalm-api
 */
final class AppsController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    private const string REST_NAMESPACE = 'loopress/v1';

    // 8 MiB of decoded bytes per asset. A single bundle chunk above this is rare for a real
    // SPA (a search page is the common case, ~1-3 MB total); chunked upload is a planned
    // follow-up. Filterable so a host with headroom can raise it.
    private const DEFAULT_MAX_ASSET_BYTES = 8 * 1024 * 1024;

    // Committing or deleting one app is hashing and a few file writes; a lock held longer than this
    // means something is stuck, better a clear 503 than a request hanging (see PagesController).
    private const int LOCK_TIMEOUT_SECONDS = 10;

    private const string NAME_ROUTE_PARAM = '(?P<name>[a-z0-9][a-z0-9-]*)';

    private const string APP_ROUTE = '/apps/' . self::NAME_ROUTE_PARAM;

    public function __construct(
        private AppsDirectory $directory,
        private AppStore $store,
        private AppsDiagnostics $diagnostics,
    ) {}

    public function register_routes(): void
    {
        $this->directory->ensureExists();

        register_rest_route(self::REST_NAMESPACE, '/apps', [
            'methods'             => 'GET',
            'callback'            => [$this, 'list_apps'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        // Registered before the /apps/<name> routes, and only for GET, so it never shadows the
        // DELETE of an app that happens to be named "diagnostics" (that stays on the name route).
        register_rest_route(self::REST_NAMESPACE, '/apps/diagnostics', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_diagnostics'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::REST_NAMESPACE, self::APP_ROUTE . '/manifest', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_manifest'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::REST_NAMESPACE, self::APP_ROUTE . '/asset', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_asset'],
            'permission_callback' => $this->permissionCallback(),
            'args'                => ['path' => ['required' => true, 'type' => 'string']],
        ]);

        register_rest_route(self::REST_NAMESPACE, self::APP_ROUTE . '/assets', [
            'methods'             => 'PUT',
            'callback'            => [$this, 'put_asset'],
            'permission_callback' => $this->codePermissionCallback(),
            'args'                => [
                'path'     => ['required' => true, 'type' => 'string'],
                'content'  => ['required' => true, 'type' => 'string'],
                'encoding' => ['required' => false, 'type' => 'string', 'default' => 'base64'],
            ],
        ]);

        register_rest_route(self::REST_NAMESPACE, self::APP_ROUTE . '/commit', [
            'methods'             => 'POST',
            'callback'            => [$this, 'commit'],
            'permission_callback' => $this->codePermissionCallback(),
        ]);

        register_rest_route(self::REST_NAMESPACE, self::APP_ROUTE, [
            'methods'             => 'DELETE',
            'callback'            => [$this, 'delete_app'],
            'permission_callback' => $this->codePermissionCallback(),
        ]);
    }

    public function get_diagnostics(): WP_REST_Response
    {
        return new WP_REST_Response($this->diagnostics->getDiagnostics(), 200);
    }

    public function list_apps(): WP_REST_Response
    {
        $records      = $this->store->all();
        $apps         = [];
        $stringOrNull = static fn(mixed $value): ?string => is_string($value) ? $value : null;
        foreach ($this->directory->listAppNames() as $name) {
            $record       = Narrow::map($records[$name] ?? null);
            $files        = $record['files'] ?? null;
            $files        = is_array($files) ? $files : [];
            $apps[] = [
                'name'       => $name,
                'buildId'    => $stringOrNull($record['buildId'] ?? null),
                'routing'    => $stringOrNull($record['routing'] ?? null),
                'deployedAt' => $stringOrNull($record['deployedAt'] ?? null),
                'fileCount'  => count($files),
                'totalBytes' => array_sum(array_map(Narrow::int(...), array_column($files, 'size'))),
                'committed'  => $record !== [],
            ];
        }

        return new WP_REST_Response($apps, 200);
    }

    public function get_manifest(WP_REST_Request $request): WP_REST_Response
    {
        $name = Narrow::string($request->get_param('name'));

        return $this->mapServiceExceptions(function () use ($name): WP_REST_Response {
            $record = $this->store->get($name) ?? throw new NotFoundException("No committed build for app \"{$name}\"");

            // Read-only check for `lps app push`: the stored manifest says what was committed,
            // not what is on disk now (an interrupted push can leave other bytes under a path).
            $onDisk = $this->directory->listAssets($name);
            $stored = $record['files'] ?? [];
            $intact = is_array($stored);
            foreach (is_array($stored) ? $stored : [] as $file) {
                $expected = is_array($file) ? Narrow::string($file['sha256'] ?? '') : '';
                $path     = is_array($file) ? Narrow::string($file['path'] ?? '') : '';
                if (($onDisk[$path]['sha256'] ?? null) !== $expected) {
                    $intact = false;
                    break;
                }
            }

            return new WP_REST_Response([
                'name'          => $name,
                'buildId'       => $record['buildId'] ?? null,
                'routing'       => $record['routing'] ?? 'hash',
                'mountSelector' => $record['mountSelector'] ?? null,
                'crossOrigin'   => $record['crossOrigin'] ?? null,
                // False when the policy was requested but not written (a site-owned .htaccess).
                // A record from before this field existed is unverified when it asks for a policy.
                'crossOriginApplied' => $record['crossOriginApplied'] ?? ( null === ( $record['crossOrigin'] ?? null ) ),
                'intact'        => $intact,
                'entry'         => $record['entry'] ?? ['scripts' => [], 'styles' => []],
                'files'         => $record['files'] ?? [],
            ], 200);
        });
    }

    public function get_asset(WP_REST_Request $request): WP_REST_Response
    {
        $name = Narrow::string($request->get_param('name'));
        $path = Narrow::string($request->get_param('path'));

        if (!AppsDirectory::isValidAppName($name) || !AppsDirectory::isValidAssetPath($path)) {
            return new WP_REST_Response(['error' => "Unsafe or unsupported asset path: {$name}/{$path}"], 400);
        }

        return $this->mapServiceExceptions(function () use ($name, $path): WP_REST_Response {
            $contents = $this->directory->readAsset($name, $path) ?? throw new NotFoundException("Asset not found: {$name}/{$path}");

            return new WP_REST_Response([
                'path'     => $path,
                'encoding' => 'base64',
                // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode -- transport encoding for a binary asset over JSON, not obfuscation.
                'content'  => base64_encode($contents),
            ], 200);
        });
    }

    public function put_asset(WP_REST_Request $request): WP_REST_Response
    {
        $name = Narrow::string($request->get_param('name'));
        $path = Narrow::string($request->get_param('path'));

        if (!AppsDirectory::isValidAppName($name)) {
            return new WP_REST_Response(['error' => 'Invalid app name'], 400);
        }
        if (!AppsDirectory::isValidAssetPath($path)) {
            return new WP_REST_Response(['error' => "Unsafe or unsupported asset path: {$path}"], 400);
        }

        return $this->mapServiceExceptions(function () use ($request, $name, $path): WP_REST_Response {
            if (strtolower(Narrow::string($request->get_param('encoding'))) !== 'base64') {
                throw new InvalidRequestException('Only base64 encoding is supported');
            }

            // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode -- transport decoding for a binary asset sent over JSON, not obfuscation.
            $decoded = base64_decode(Narrow::string($request->get_param('content')), true);
            if ($decoded === false) {
                throw new InvalidRequestException('content is not valid base64');
            }

            $max = Filters::int('loopress_app_max_asset_bytes', self::DEFAULT_MAX_ASSET_BYTES);
            if (strlen($decoded) > $max) {
                throw new TooLargeException(sprintf(
                    'Asset %s is %d bytes, over the %d byte per-file limit. Split the bundle or raise loopress_app_max_asset_bytes.',
                    $path,
                    strlen($decoded),
                    $max,
                ));
            }

            try {
                $this->directory->writeAsset($name, $path, $decoded);
            } catch (\RuntimeException | \InvalidArgumentException $e) {
                throw new InvalidRequestException($e->getMessage(), 0, $e);
            }

            return new WP_REST_Response(['path' => $path, 'size' => strlen($decoded)], 200);
        });
    }

    public function commit(WP_REST_Request $request): WP_REST_Response
    {
        $name = Narrow::string($request->get_param('name'));
        if (!AppsDirectory::isValidAppName($name)) {
            return new WP_REST_Response(['error' => 'Invalid app name'], 400);
        }

        return $this->mapServiceExceptions(fn(): WP_REST_Response => $this->locked(
            fn(): WP_REST_Response => $this->commitManifest($name, $request->get_json_params()),
        ));
    }

    /**
     * Every app's record lives in one option, read then written back whole: two deployments
     * finishing together (two CI jobs on one site) would each drop the other's record. MySQL
     * named lock scoped by database and table prefix, released by MySQL if the request dies, like
     * PushesController. Taken before anything is written, so a 503 leaves the site untouched.
     *
     * @param callable(): WP_REST_Response $work
     */
    private function locked(callable $work): WP_REST_Response
    {
        /** @var \wpdb $wpdb */
        global $wpdb;

        // Lock names are server-wide and capped at 64 characters, hence the hash.
        $lock = 'loopress_apps_' . hash('xxh3', $wpdb->dbname . '.' . $wpdb->prefix);
        if ((string) $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, %d)', $lock, self::LOCK_TIMEOUT_SECONDS)) !== '1') {
            return new WP_REST_Response(['error' => 'Another app is still being deployed on this site. Try again in a moment.'], 503);
        }

        try {
            $this->store->refresh();

            return $work();
        } finally {
            $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
        }
    }

    private function commitManifest(string $name, mixed $body): WP_REST_Response
    {
        if (!is_array($body)) {
            throw new InvalidRequestException('Invalid manifest: request body must be a JSON object');
        }

        try {
            $manifest = AppManifest::normalize($body);
        } catch (\InvalidArgumentException $e) {
            throw new InvalidRequestException('Invalid manifest: ' . $e->getMessage(), 0, $e);
        }

        // Every declared file must already be on disk with the exact hash the manifest claims.
        $onDisk = $this->directory->listAssets($name);
        foreach ($manifest['files'] as $file) {
            $actual = $onDisk[$file['path']]['sha256'] ?? null;
            if ($actual !== $file['sha256']) {
                return new WP_REST_Response([
                    'error'   => $actual === null
                        ? "Asset not uploaded: {$file['path']}"
                        : "Asset hash mismatch, re-upload: {$file['path']}",
                    'code'    => 'incomplete_upload',
                ], 409);
            }
        }

        // N-1 grace: a lazy chunk referenced by the build we are replacing must keep resolving
        // for visitors who already loaded its index.html. Keep exactly the previous
        // generation's files, drop anything older.
        // Recommitting the build already live (an older CLI, a settings-only change) is not a new
        // generation: it keeps the grace files it had instead of demoting itself to "previous".
        $previous      = $this->store->get($name);
        $previousFiles = $previous['files'] ?? null;
        if ($previous !== null && $this->sameFiles($previousFiles, $manifest['files'])) {
            $previous = ['files' => $previous['previousManifest'] ?? []];
            $previousFiles = $previous['files'];
        }
        try {
            $crossOriginApplied = $this->directory->writeCrossOriginPolicy($name, $manifest['crossOrigin']);
        } catch (\InvalidArgumentException $e) {
            throw new FileWriteException($e->getMessage(), 0, $e); // a 500, like a failed write
        }

        $this->store->put($name, [
            'buildId'          => $manifest['buildId'],
            'routing'          => $manifest['routing'],
            'mountSelector'    => $manifest['mountSelector'],
            'crossOrigin'      => $manifest['crossOrigin'],
            'crossOriginApplied' => $crossOriginApplied,
            'entry'            => $manifest['entry'],
            'files'            => $manifest['files'],
            'previousManifest' => is_array($previousFiles) ? $previousFiles : [],
            'deployedAt'       => gmdate('c'),
        ]);

        // Cleanup comes last: the manifest is saved, so the old files are no longer needed by it.
        $removed = $this->removeStaleAssets($name, array_keys($onDisk), [
            ...array_column($manifest['files'], 'path'),
            ...$this->previousPaths($previous),
        ]);

        return new WP_REST_Response([
            'name'      => $name,
            'buildId'   => $manifest['buildId'],
            'fileCount' => count($manifest['files']),
            // Echoed only when applied, so the CLI warns for an older plugin (which ignores the
            // field) and for an app .htaccess the site owner manages.
            'crossOrigin' => $crossOriginApplied ? $manifest['crossOrigin'] : null,
            'removed'   => $removed,
        ], 200);
    }

    /**
     * @param string[] $onDisk
     * @param string[] $keepPaths
     * @return string[] the removed paths
     */
    private function removeStaleAssets(string $name, array $onDisk, array $keepPaths): array
    {
        $removed = [];
        foreach ($onDisk as $existing) {
            if (!in_array($existing, $keepPaths, true)) {
                try {
                    $this->directory->removeAsset($name, $existing);
                } catch (\RuntimeException) {
                    continue; // the commit is saved, a leftover file is retried by the next one
                }
                $removed[] = $existing;
            }
        }

        return $removed;
    }

    public function delete_app(WP_REST_Request $request): WP_REST_Response
    {
        $name = Narrow::string($request->get_param('name'));

        return $this->mapServiceExceptions(fn(): WP_REST_Response => $this->locked(function () use ($name): WP_REST_Response {
            if (!$this->directory->hasApp($name) && $this->store->get($name) === null) {
                throw new NotFoundException("Unknown app \"{$name}\"");
            }

            $this->directory->deleteApp($name);
            $this->store->forget($name);

            return new WP_REST_Response(['name' => $name, 'deleted' => true], 200);
        }));
    }

    /**
     * @param array<int, array{path: string, sha256: string, size: int}> $files
     */
    private function sameFiles(mixed $stored, array $files): bool
    {
        if (!is_array($stored) || count($stored) !== count($files)) {
            return false;
        }
        $hashes = [];
        foreach ($stored as $file) {
            if (!is_array($file)) {
                return false;
            }
            $hashes[Narrow::string($file['path'] ?? '')] = Narrow::string($file['sha256'] ?? '');
        }
        foreach ($files as $file) {
            if (($hashes[$file['path']] ?? null) !== $file['sha256']) {
                return false;
            }
        }

        return true;
    }

    /**
     * @param array<string, mixed>|null $record
     * @return string[]
     */
    private function previousPaths(?array $record): array
    {
        if ($record === null) {
            return [];
        }
        $files = $record['files'] ?? null;
        $paths = [];
        foreach (is_array($files) ? $files : [] as $file) {
            $path = is_array($file) ? ($file['path'] ?? null) : null;
            if (is_string($path)) {
                $paths[] = $path;
            }
        }

        return $paths;
    }
}
