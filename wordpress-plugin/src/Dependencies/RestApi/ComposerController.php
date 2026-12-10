<?php

declare(strict_types=1);

namespace Loopress\Dependencies\RestApi;

use Composer\Semver\VersionParser;
use Loopress\Dependencies\Exception\ConcurrentOperationException;
use Loopress\Dependencies\Exception\UnmanagedPackageException;
use Loopress\Dependencies\Service\ComposerService;
use Loopress\Infrastructure\Narrow;
use Loopress\RestApi\MapsServiceExceptions;
use Loopress\RestApi\RequiresCodeCapability;
use Loopress\RestApi\RequiresManageOptionsCapability;
use WP_Error;
use WP_REST_Request;
use WP_REST_Response;

final class ComposerController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    private const NAMESPACE = 'loopress/v1';

    // The client composer.lock is advisory (the server resolves composer.json itself, it never
    // installs from this), but sync() still parses it for the drift report, so bound it: a
    // multi-megabyte "lock" string is only a memory sink. A real composer.lock for a large
    // project is well under this.
    private const MAX_LOCK_BYTES = 5 * 1024 * 1024;

    public function __construct(private ComposerService $composerService) {}

    public function register_routes(): void
    {
        register_rest_route(self::NAMESPACE, '/composer/require', [
            'methods'             => 'POST',
            'callback'            => [$this, 'require_package'],
            'permission_callback' => $this->localOnlyPermissionCallback(),
            'args'                => [
                'package' => $this->packageArg(required: true),
                'version' => $this->versionArg(required: false, defaultVersion: '*'),
            ],
        ]);

        register_rest_route(self::NAMESPACE, '/composer/remove', [
            'methods'             => 'POST',
            'callback'            => [$this, 'remove_package'],
            'permission_callback' => $this->localOnlyPermissionCallback(),
            'args'                => [
                'package' => $this->packageArg(required: true),
            ],
        ]);

        register_rest_route(self::NAMESPACE, '/composer/versions', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_versions'],
            'permission_callback' => $this->permissionCallback(),
            'args'                => [
                'package' => $this->packageArg(required: true),
            ],
        ]);

        register_rest_route(self::NAMESPACE, '/composer/installed', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_installed'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/repair', [
            'methods'             => 'POST',
            'callback'            => [$this, 'repair'],
            'permission_callback' => $this->localOnlyPermissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/diagnostics', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_diagnostics'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/outdated', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_outdated'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/audit', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_audit'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/fix-platform', [
            'methods'             => 'POST',
            'callback'            => [$this, 'fix_platform'],
            'permission_callback' => $this->localOnlyPermissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/json', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_json'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/lock', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_lock'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route(self::NAMESPACE, '/composer/sync', [
            'methods'             => 'POST',
            'callback'            => [$this, 'sync'],
            'permission_callback' => $this->fileModsPermissionCallback(),
            'args'                => [
                'intent' => [
                    'required' => true,
                    'type'     => 'object',
                    // Which libraries / WordPress.org plugins / themes at which versions. The
                    // plugin renders composer.json from this; the CLI never sends the file.
                ],
                'lock' => [
                    'required' => false,
                    // Nullable: the CLI sends an explicit `null` (not an omitted key) when the
                    // project has no composer.lock yet. Advisory only: the server never installs
                    // from this lock, it only parses it to report which resolved versions moved.
                    'type'              => ['string', 'null'],
                    'validate_callback' => [self::class, 'validateLockArg'],
                ],
                'force' => [
                    'required' => false,
                    'type'     => 'boolean',
                    'default'  => false,
                ],
            ],
        ]);
    }

    public function get_versions(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $versions = $this->composerService->getVersions(Narrow::string($request->get_param('package')));

            if ($versions === null) {
                return new WP_REST_Response(['error' => 'Package not found'], 404);
            }

            return new WP_REST_Response($versions);
        });
    }

    public function get_installed(WP_REST_Request $request): WP_REST_Response
    {
        return new WP_REST_Response($this->composerService->getInstalled(), 200);
    }

    public function require_package(WP_REST_Request $request): WP_REST_Response
    {
        $package = Narrow::string($request->get_param('package'));
        $version = Narrow::string($request->get_param('version'));

        try {
            $output = $this->composerService->requirePackage($package, $version);
            return new WP_REST_Response(['message' => "{$package}:{$version} installed successfully.", 'output' => $output], 200);
        } catch (ConcurrentOperationException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 409);
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => "Failed to install {$package}:{$version}.", 'output' => $e->getMessage()], 500);
        }
    }

    public function remove_package(WP_REST_Request $request): WP_REST_Response
    {
        $package = Narrow::string($request->get_param('package'));

        try {
            $output = $this->composerService->removePackage($package);
            return new WP_REST_Response(['message' => "{$package} removed successfully.", 'output' => $output], 200);
        } catch (ConcurrentOperationException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 409);
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => "Failed to remove {$package}.", 'output' => $e->getMessage()], 500);
        }
    }

    public function repair(WP_REST_Request $request): WP_REST_Response
    {
        try {
            $output = $this->composerService->repair();
            return new WP_REST_Response(['message' => 'Dependencies repaired successfully.', 'output' => $output], 200);
        } catch (ConcurrentOperationException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 409);
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => 'Repair failed.', 'output' => $e->getMessage()], 500);
        }
    }

    public function get_diagnostics(WP_REST_Request $request): WP_REST_Response
    {
        return new WP_REST_Response($this->composerService->getDiagnostics(), 200);
    }

    public function get_outdated(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(
            fn(): WP_REST_Response => new WP_REST_Response($this->composerService->getOutdated(), 200),
            [ConcurrentOperationException::class => 409],
        );
    }

    public function get_audit(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(
            fn(): WP_REST_Response => new WP_REST_Response($this->composerService->audit(), 200),
            [ConcurrentOperationException::class => 409],
        );
    }

    public function fix_platform(WP_REST_Request $request): WP_REST_Response
    {
        try {
            $this->composerService->fixPlatform();
            return new WP_REST_Response([
                'message'      => 'config.platform.php updated to ' . PHP_VERSION,
                'php_version'  => PHP_VERSION,
                'platform_php' => PHP_VERSION,
            ], 200);
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 500);
        }
    }

    public function get_json(WP_REST_Request $request): WP_REST_Response
    {
        $json = $this->composerService->getJson();

        if ($json === null) {
            return new WP_REST_Response(['error' => 'composer.json not found'], 404);
        }

        return new WP_REST_Response(['composerJson' => $json], 200);
    }

    public function get_lock(WP_REST_Request $request): WP_REST_Response
    {
        $lock = $this->composerService->getLock();

        if ($lock === null) {
            return new WP_REST_Response(['error' => 'composer.lock not found'], 404);
        }

        return new WP_REST_Response(['composerLock' => $lock], 200);
    }

    public function sync(WP_REST_Request $request): WP_REST_Response
    {
        $intent = $request->get_param('intent');
        $lock   = $request->get_param('lock');
        // validateLockArg() already refused anything but a string or null.
        $lock   = is_string($lock) ? $lock : null;
        $force  = (bool) $request->get_param('force');

        if (!is_array($intent)) {
            return new WP_REST_Response(['error' => 'Invalid intent: expected an object.'], 400);
        }

        // Each section, when present, must be a slug => version-string map. Without this a
        // scalar reaches ComposerService::applyWpackagistSection(?array $section) and fatals
        // instead of returning a clean 400.
        $sections = [];
        foreach (['libraries', 'plugins', 'themes'] as $section) {
            if (!isset($intent[$section])) {
                continue;
            }
            if (!$this->isStringMap($intent[$section])) {
                return new WP_REST_Response(
                    ['error' => "Invalid intent.{$section}: expected an object of slug => version."],
                    400,
                );
            }
            $sections[$section] = $intent[$section];
        }

        try {
            $result = $this->composerService->sync($sections, $lock, $force);
            return new WP_REST_Response($result, 200);
        } catch (UnmanagedPackageException $e) {
            return new WP_REST_Response(
                ['error' => 'unmanaged_plugins_present', 'collisions' => $e->collisions],
                422,
            );
        } catch (\InvalidArgumentException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 400);
        } catch (ConcurrentOperationException $e) {
            return new WP_REST_Response(['error' => $e->getMessage()], 409);
        } catch (\RuntimeException $e) {
            return new WP_REST_Response(['error' => 'Composer push failed.', 'output' => $e->getMessage()], 500);
        }
    }

    /**
     * The `lock` sync arg: an optional string (or explicit null) capped at MAX_LOCK_BYTES.
     * Public + static so it works as a `validate_callback` (WP calls it via call_user_func).
     */
    public static function validateLockArg(mixed $value): bool
    {
        if ($value === null) {
            return true;
        }

        return is_string($value) && strlen($value) <= self::MAX_LOCK_BYTES;
    }

    /** @phpstan-assert-if-true array<string, string> $value */
    private function isStringMap(mixed $value): bool
    {
        if (!is_array($value)) {
            return false;
        }

        foreach ($value as $key => $item) {
            if (!is_string($key) || !is_string($item)) {
                return false;
            }
        }

        return true;
    }

    // WordPress's own switch for no code changes at runtime: the DISALLOW_FILE_MODS constant or
    // its file_mod_allowed filter. An explicit operator intent, so every Composer route that
    // writes files honours it, the CLI's composer push included.
    public static function fileModsAllowed(): bool
    {
        return wp_is_file_mod_allowed('loopress_composer');
    }

    // Changing dependencies from wp-admin (require, remove, repair) is a code change with no
    // commit behind it, so it is a local development convenience only. WordPress reports
    // "production" when the type is unset, which makes the safe side the default.
    public static function composerWritable(): bool
    {
        return self::fileModsAllowed() && in_array(wp_get_environment_type(), ['local', 'development'], true);
    }

    /** @return callable(): (bool|WP_Error) */
    private function localOnlyPermissionCallback(): callable
    {
        $fileMods = $this->fileModsPermissionCallback();

        return static function () use ($fileMods): bool|WP_Error {
            $allowed = $fileMods();
            if ($allowed !== true) {
                return $allowed;
            }

            if (!in_array(wp_get_environment_type(), ['local', 'development'], true)) {
                return new WP_Error(
                    'loopress_composer_local_only',
                    'Dependencies cannot be changed from wp-admin on this site: change them in the repo and run `lps composer push`.',
                    ['status' => 403],
                );
            }

            return true;
        };
    }

    /** @return callable(): (bool|WP_Error) */
    private function fileModsPermissionCallback(): callable
    {
        $canChangeCode = $this->codePermissionCallback();

        return static function () use ($canChangeCode): bool|WP_Error {
            $allowed = $canChangeCode();
            if ($allowed !== true) {
                return $allowed;
            }

            if (!self::fileModsAllowed()) {
                return new WP_Error(
                    'loopress_file_mods_disallowed',
                    'File modifications are disabled on this site (DISALLOW_FILE_MODS), so Composer dependencies are read-only.',
                    ['status' => 403],
                );
            }

            return true;
        };
    }

    /** @return array<string, mixed> */
    private function packageArg(bool $required): array
    {
        return [
            'required'          => $required,
            'type'              => 'string',
            'description'       => 'Composer package name (vendor/package)',
            'validate_callback' => fn(mixed $v): bool => is_string($v) && (bool) preg_match('/^[a-z0-9][a-z0-9\._-]*\/[a-z0-9][a-z0-9\._-]*$/i', $v),
            'sanitize_callback' => 'sanitize_text_field',
        ];
    }

    /** @return array<string, mixed> */
    private function versionArg(bool $required, string $defaultVersion = '*'): array
    {
        return [
            'required'          => $required,
            'default'           => $defaultVersion,
            'type'              => 'string',
            'description'       => 'Composer version constraint',
            // Delegates to the same parser Composer itself uses to interpret `composer require`
            // constraints, instead of a hand-rolled regex trying to approximate its syntax.
            'validate_callback' => function (mixed $v): bool {
                if (!is_string($v)) {
                    return false;
                }
                try {
                    (new VersionParser())->parseConstraints($v);
                    return true;
                } catch (\UnexpectedValueException) {
                    return false;
                }
            },
            'sanitize_callback' => 'sanitize_text_field',
        ];
    }
}
