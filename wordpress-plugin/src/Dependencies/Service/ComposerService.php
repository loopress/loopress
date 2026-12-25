<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Service;

use Loopress\Dependencies\Exception\ComposerException;
use Loopress\Dependencies\Exception\UnmanagedPackageException;
use Loopress\Dependencies\Infrastructure\ComposerRunner;
use Loopress\Dependencies\Infrastructure\LeftoverFolders;
use Loopress\Dependencies\Infrastructure\LoopressEnvironment;
use Loopress\Dependencies\Infrastructure\PackagistClient;
use Loopress\Shared\Narrow;
use Nyholm\Psr7\Request;
use Psr\Http\Client\ClientExceptionInterface;
use Psr\Http\Client\ClientInterface;

class ComposerService
{
    private const string VENDOR_EXPOSURE_CACHE_KEY = 'loopress_vendor_publicly_accessible';

    /** @psalm-api built by the DI container */
    public function __construct(
        private readonly LoopressEnvironment $environment,
        private readonly ComposerRunner $composerRunner,
        private readonly PackagistClient $packagistClient,
        private readonly ClientInterface $httpClient,
        private readonly LibraryCollisionDetector $collisionDetector,
    ) {}

    /** @return array<int, array<string, mixed>>|null */
    public function getVersions(string $package): ?array
    {
        return $this->packagistClient->getVersions($package);
    }

    // LoopressEnvironment can't run Composer itself (it has no ComposerRunner: that would be
    // a constructor cycle, ComposerRunner already depends on LoopressEnvironment), so it only
    // flags when composer.json was migrated to add the lib/ autoload entry. This service has
    // both dependencies already, so it's where the flag actually gets acted on.
    //
    // Best-effort: getInstalled()/getDiagnostics()/getJson() (this method's only callers)
    // don't wrap this call in a try/catch the way requirePackage()/repair()/etc. do, a
    // dump-autoload failure here (e.g. another Composer operation holding the lock) would
    // otherwise turn a plain read into an uncaught exception. composer.json is already
    // patched by this point regardless, so retryLibAutoloadDump() re-flags the pending
    // migration on failure rather than letting needsLibAutoloadDump()'s own take-semantics
    // silently discard it, still self-heals anyway the next time any real Composer operation
    // runs (require/update/repair all regenerate the autoloader from the composer.json
    // already on disk, lib/ entry included), just not before then.
    private function ensureInitialized(): void
    {
        $this->environment->ensureInitialized();

        if ($this->environment->needsLibAutoloadDump()) {
            try {
                $this->composerRunner->run(['dump-autoload']);
            } catch (\Throwable $e) {
                $this->environment->retryLibAutoloadDump();
                error_log('Loopress composer: failed to dump the autoloader after adding lib/: ' . $e->getMessage()); // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- a background failure with no request to report it to, logged where the site owner looks
            }
        }
    }

    // `require` then `require-dev` (a local push keeps it apart), each entry saying which.
    /** @return list<array{name: string, constraint: mixed, version: mixed, dev: bool}> */
    public function getInstalled(): array
    {
        $this->ensureInitialized();

        $json      = $this->environment->readComposerJson();
        $locked    = $this->getLockedVersions();
        $installed = [];

        foreach (['require' => false, 'require-dev' => true] as $section => $dev) {
            $packages = $json[$section] ?? [];
            if (!is_array($packages)) {
                continue;
            }
            foreach ($packages as $name => $constraint) {
                $name        = (string) $name;
                $installed[] = [
                    'name'       => $name,
                    'constraint' => $constraint,
                    'version'    => $locked[$name] ?? $constraint,
                    'dev'        => $dev,
                ];
            }
        }

        return $installed;
    }

    /** @return array<string, string> package name to exact locked version */
    private function getLockedVersions(): array
    {
        $versions = [];
        foreach ($this->parseLockedPackages($this->environment->readComposerLock()) as $name => $version) {
            if ($version !== null) {
                $versions[$name] = $version;
            }
        }

        return $versions;
    }

    public function requirePackage(string $package, string $version): string
    {
        $result = $this->composerRunner->run(['require', "{$package}:{$version}"]);

        if ($result['exit_code'] !== 0) {
            throw new ComposerException(esc_html($result['output']));
        }

        return $result['output'];
    }

    public function removePackage(string $package): string
    {
        $result = $this->composerRunner->run(['remove', $package]);

        if ($result['exit_code'] !== 0) {
            throw new ComposerException(esc_html($result['output']));
        }

        return $result['output'];
    }

    public function repair(): string
    {
        $result = $this->composerRunner->run(['install']);

        if ($result['exit_code'] !== 0) {
            throw new ComposerException(esc_html($result['output']));
        }

        return $result['output'];
    }

    /** @return array{php_version: string, platform_php: mixed, issues: list<array{code: string, message: string}>, collisions: list<array{package: string, version: string, class: string, file: string, owner: string, ownerVersion: ?string}>} */
    public function getDiagnostics(): array
    {
        $this->ensureInitialized();

        $phpVersion  = PHP_VERSION;
        $json        = $this->environment->readComposerJson();
        $platformPhp = LoopressEnvironment::jsonGet($json, 'config', 'platform', 'php');
        $issues      = [];

        // A pin lower than the server's PHP is the developer's choice (e.g. the lowest PHP across
        // their environments) and stays silent; a higher one may let in packages the server cannot run.
        if (is_string($platformPhp) && version_compare($platformPhp, $phpVersion, '>')) {
            $issues[] = [
                'code'    => 'platform_php_above_server',
                'message' => "config.platform.php is {$platformPhp} but the server is running PHP {$phpVersion}. Packages may be installed that need a PHP version this server does not have.",
            ];
        }

        if ($this->isVendorPubliclyAccessible()) {
            $issues[] = [
                'code'    => 'vendor_publicly_accessible',
                'message' => 'vendor/ is reachable over HTTP: dependency names and versions are exposed, and any bundled PHP file can be requested directly. The .htaccess written alongside it is not being enforced by this webserver (likely nginx, or AllowOverride disabled); add an equivalent server-level rule denying access to wp-content/loopress/vendor/.',
            ];
        }

        $collisions = $this->detectCollisions();
        foreach ($collisions as $collision) {
            $issues[] = [
                'code'    => 'library_collision',
                'message' => $this->collisionMessage($collision),
            ];
        }

        return [
            'php_version'  => $phpVersion,
            'platform_php' => $platformPhp,
            'issues'       => $issues,
            'collisions'   => $collisions,
        ];
    }

    /** @return list<array{package: string, version: string, class: string, file: string, owner: string, ownerVersion: ?string}> */
    private function detectCollisions(): array
    {
        if ($this->environment->getAutoloadPath() === null) {
            return [];
        }

        // Read with constant(): the static analysers know WP_CONTENT_DIR, not WP_PLUGIN_DIR.
        $pluginDir = defined('WP_PLUGIN_DIR') ? constant('WP_PLUGIN_DIR') : null;

        try {
            return $this->collisionDetector->detect(
                $this->environment->getLoopressDir() . 'vendor',
                is_string($pluginDir) ? $pluginDir : WP_CONTENT_DIR . '/plugins',
                static function (string $slug): ?string {
                    if (!function_exists('get_plugins')) {
                        require_once ABSPATH . 'wp-admin/includes/plugin.php';
                    }
                    foreach (get_plugins() as $file => $plugin) {
                        if (str_starts_with((string) $file, $slug . '/')) {
                            return Narrow::string($plugin['Name'] ?? '', $slug);
                        }
                    }

                    return null;
                },
            );
        } catch (\Throwable $e) {
            // A report only: a library that fails to load here must not break the diagnostics.
            error_log('Loopress composer: library collision check failed: ' . $e->getMessage()); // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- a background failure with no request to report it to, logged where the site owner looks

            return [];
        }
    }

    /** @param array{package: string, version: string, class: string, file: string, owner: string, ownerVersion: ?string} $collision */
    private function collisionMessage(array $collision): string
    {
        $theirs = $collision['ownerVersion'] ?? 'unknown version';

        return "{$collision['package']} {$collision['version']} from composer.json is not the copy this site runs: {$collision['class']} is served by {$collision['owner']} ({$theirs}, {$collision['file']}). Hooks and routes using this library run that copy. Require a version range both accept, or see \"Other plugins' copies of a library\" in the Composer documentation.";
    }

    // LoopressEnvironment::ensureVendorDir() writes a .htaccess denying access to vendor/, but
    // .htaccess only works where the webserver actually reads it (Apache/LiteSpeed with
    // AllowOverride enabled); nginx ignores it outright. Verify from the outside, over a real
    // HTTP request, instead of assuming the file on disk is being honoured. Cached: this is a
    // network round-trip on every diagnostics load otherwise.
    private function isVendorPubliclyAccessible(): bool
    {
        $cached = get_transient(self::VENDOR_EXPOSURE_CACHE_KEY);
        $cachedExposed = is_array($cached) ? ($cached['exposed'] ?? null) : null;
        if (is_bool($cachedExposed)) {
            return $cachedExposed;
        }

        $exposed = false;
        try {
            $url      = content_url('loopress/vendor/composer/installed.json');
            $response = $this->httpClient->sendRequest(new Request('GET', $url));
            $exposed  = $response->getStatusCode() === 200;
        } catch (ClientExceptionInterface) { // phpcs:ignore Generic.CodeAnalysis.EmptyStatement.DetectedCatch -- // Network failure: don't report a false positive, just retry at the next cache expiry
        }

        set_transient(self::VENDOR_EXPOSURE_CACHE_KEY, ['exposed' => $exposed], DAY_IN_SECONDS);

        return $exposed;
    }

    /** @return list<array{name: mixed, version: mixed, latest: mixed}> */
    public function getOutdated(): array
    {
        $result = $this->composerRunner->run(['outdated'], ['--direct' => true, '--format' => 'json']);

        if ($result['exit_code'] !== 0) {
            throw new ComposerException(esc_html($result['output']));
        }

        $data      = $this->parseJsonOutput($result['output'], 'outdated');
        $installed = $data['installed'] ?? null;

        $outdated = [];
        foreach (is_array($installed) ? $installed : [] as $package) {
            if (is_array($package) && ($package['version'] ?? null) !== ($package['latest'] ?? null)) {
                $outdated[] = [
                    'name'    => $package['name'] ?? null,
                    'version' => $package['version'] ?? null,
                    'latest'  => $package['latest'] ?? null,
                ];
            }
        }

        return $outdated;
    }

    /** @return array{advisories: mixed, abandoned: mixed} */
    public function audit(): array
    {
        $result = $this->composerRunner->run(['audit'], ['--format' => 'json']);

        // Exit code 1 means advisories found; not an error, just a non-empty report.
        if ($result['exit_code'] > 1) {
            throw new ComposerException(esc_html($result['output']));
        }

        $data = $this->parseJsonOutput($result['output'], 'audit');

        return [
            'advisories' => $data['advisories'] ?? [],
            'abandoned'  => $data['abandoned'] ?? [],
        ];
    }

    /**
     * Composer's JSON-format commands (`outdated`, `audit`) sometimes emit a non-JSON preamble
     * (a deprecation notice, a warning) before the actual object; this strips it and decodes
     * what's left.
     *
     * @return array<string, mixed>
     */
    private function parseJsonOutput(string $raw, string $context): array
    {
        $start = strpos($raw, '{');
        $json  = $start !== false ? substr($raw, $start) : '{}';
        $data  = json_decode($json, true);

        if (json_last_error() !== JSON_ERROR_NONE) {
            throw new ComposerException("Failed to parse composer {$context} output: " . esc_html(json_last_error_msg()));
        }

        return Narrow::map($data);
    }

    public function getJson(): ?string
    {
        $this->ensureInitialized();
        return $this->environment->readComposerJsonRaw();
    }

    public function getLock(): ?string
    {
        return $this->environment->readComposerLock();
    }

    /**
     * Apply a sync intent (which libraries / WordPress.org plugins / themes at which versions)
     * to the site's composer.json and run Composer. The plugin, not the CLI, owns the shape of
     * composer.json: the CLI never sends a file, only the intent, so an old or hand-rolled CLI
     * can't push a composer.json that installs into the wrong place.
     *
     * The client's composer.lock ($clientLock) is advisory only. It is never written to disk and
     * never handed to Composer: `composer install` would replay it verbatim, fetching every
     * packages[].dist.url it names (server-side request forgery) and regenerating
     * vendor/composer/autoload_files.php from attacker-hosted archives, which the plugin then
     * require()s on every request (remote code execution). Composer always resolves the
     * plugin-rendered composer.json against its own repositories instead. $clientLock is only
     * parsed, after the fact, to report which locked versions the server resolution moved.
     *
     * @param array{libraries?: array<string, string>, librariesDev?: array<string, string>, plugins?: array<string, string>, themes?: array<string, string>} $intent
     * @return array{message: string, output: string, composerJson: string, composerLock: ?string, removed: list<string>, lockDrift: list<array{name: string, from: ?string, to: ?string}>}
     */
    public function sync(array $intent, ?string $clientLock, bool $force): array
    {
        // The site's own lock, whatever the CLI believes its environment is: `require-dev` is
        // installed on a local site only. WordPress reports "production" when the type is unset.
        // A plugin from before `librariesDev` never sees it: the CLI merges it into `libraries`.
        if (isset($intent['librariesDev']) && $intent['librariesDev'] !== [] && wp_get_environment_type() !== 'local') {
            throw new \InvalidArgumentException(sprintf(
                'This site reports the environment type "%s", so it does not install require-dev. Set the environment type to "local" on the site (define( \'WP_ENVIRONMENT_TYPE\', \'local\' ); in wp-config.php) or fix the type in loopress.json.',
                esc_html(wp_get_environment_type()),
            ));
        }

        $this->ensureInitialized();

        return $this->composerRunner->exclusively(fn (): array => $this->syncLocked($intent, $clientLock, $force));
    }

    /**
     * @param array{libraries?: array<string, string>, librariesDev?: array<string, string>, plugins?: array<string, string>, themes?: array<string, string>} $intent
     * @return array{message: string, output: string, composerJson: string, composerLock: ?string, removed: list<string>, lockDrift: list<array{name: string, from: ?string, to: ?string}>}
     */
    private function syncLocked(array $intent, ?string $clientLock, bool $force): array
    {
        $previousJson = $this->environment->readComposerJson();
        $previousLock = $this->environment->readComposerLock();

        $rendered = $this->renderComposerJson($previousJson, $intent);
        // `require-dev` installs into the same directories as `require`: check both maps.
        $newRequire = Narrow::stringMap($rendered['require'] ?? []) + Narrow::stringMap($rendered['require-dev'] ?? []);
        $staged     = $this->handleCollisions($newRequire, $previousLock, $force);

        $previousLockedNames = $this->lockedPackageNames($previousLock);

        try {
            $this->environment->writeComposerJson($rendered);
        } catch (ComposerException $e) {
            // Nothing was installed: the directories moved aside go back.
            $this->restoreStaged($staged);
            throw $e;
        }

        // A client HTTP timeout must not kill Composer mid-run and leave vendor/ or the lock
        // half-written; let it finish even if the CLI already gave up on the response.
        if (function_exists('ignore_user_abort')) {
            ignore_user_abort(true);
        }

        // Always `update`, never `install`: resolve the plugin-owned composer.json from
        // scratch rather than replaying a client-supplied lock (see the method docblock).
        $result = $this->composerRunner->run(['update']);

        if ($result['exit_code'] !== 0) {
            // Restore the previous manifests so a failed sync doesn't leave the site
            // pointing at dependencies that were never actually installed.
            $this->environment->writeComposerJson($previousJson);
            if ($previousLock !== null) {
                $this->environment->writeComposerLock($previousLock);
            } else {
                // `composer update` on a lockless project just wrote a fresh composer.lock;
                // drop it so a failed sync leaves no lock for a never-installed dependency set.
                $this->environment->deleteComposerLock();
            }

            // A force-takeover's original directory was moved aside, not deleted, precisely so
            // a Composer run that never finished replacing it can get it back.
            $this->restoreStaged($staged);

            throw new ComposerException(esc_html($result['output']));
        }

        foreach ($staged as $stagedPath) {
            $this->environment->discardStagedDir($stagedPath);
        }

        $newLock = $this->environment->readComposerLock();
        $removed = array_values(array_diff($previousLockedNames, $this->lockedPackageNames($newLock)));
        $this->assertRemovedFoldersGone($previousLock, $removed, $rendered, $result['output']);

        return [
            'message'      => 'Composer run completed.',
            'output'       => $result['output'],
            'composerJson' => $this->environment->readComposerJsonRaw() ?? '',
            'composerLock' => $newLock,
            'removed'      => $removed,
            'lockDrift'    => $this->computeLockDrift($clientLock, $newLock),
        ];
    }

    /** @param array<string, string> $staged */
    private function restoreStaged(array $staged): void
    {
        foreach ($staged as $vendorName => $stagedPath) {
            $this->environment->restoreStagedDir($vendorName, $stagedPath);
        }
    }

    /**
     * Composer can drop a package from the lock and still leave its folder: a sync that says it
     * removed a plugin while the plugin is still in wp-content/plugins must fail, not succeed.
     *
     * @param list<string> $removed
     * @param array<array-key, mixed> $composerJson
     */
    private function assertRemovedFoldersGone(?string $previousLock, array $removed, array $composerJson, string $output): void
    {
        $left = LeftoverFolders::find($previousLock, $removed, $composerJson, $this->environment->getLoopressDir());
        // A folder an earlier sync reported is no longer in the lock: keep checking it until it is gone.
        foreach ($this->environment->readPendingRemovals() as $name => $path) {
            if (!isset($left[$name]) && is_dir($path)) {
                $left[$name] = $path;
            }
        }
        $this->environment->writePendingRemovals($left);
        if ($left === []) {
            return;
        }

        $lines = [];
        foreach ($left as $name => $path) {
            $lines[] = "{$name}: {$path}";
        }

        throw new ComposerException(esc_html(
            $output . "\n\nComposer removed these packages from composer.lock but their folders are still on the server:\n"
            . implode("\n", $lines)
            . "\nDelete them by hand (from wp-admin for a plugin or a theme).",
        ));
    }

    /**
     * Compare the versions the client's local composer.lock had pinned against the versions the
     * server actually resolved, so `lps composer push` can tell the developer their local lock
     * is now stale. Purely informational: the client lock never drove the install.
     *
     * @return list<array{name: string, from: ?string, to: ?string}>
     */
    private function computeLockDrift(?string $clientLock, ?string $resolvedLock): array
    {
        if ($clientLock === null) {
            return [];
        }

        $client   = $this->parseLockedPackages($clientLock);
        $resolved = $this->parseLockedPackages($resolvedLock);

        $drift = [];
        foreach ($resolved as $name => $version) {
            $before = $client[$name] ?? null;
            if ($before !== $version) {
                $drift[] = ['name' => (string) $name, 'from' => $before, 'to' => $version];
            }
        }
        foreach ($client as $name => $version) {
            if (!array_key_exists($name, $resolved)) {
                $drift[] = ['name' => (string) $name, 'from' => $version, 'to' => null];
            }
        }

        array_multisort(array_column($drift, 'name'), SORT_STRING, $drift);

        return $drift;
    }

    /**
     * Rebuild composer.json from the plugin-owned scaffold plus the intent. Each intent section
     * is authoritative for its namespace: a present `plugins` replaces every wpackagist-plugin/*
     * require, a present `libraries` replaces every non-wpackagist require, a present `librariesDev` replaces `require-dev`, an omitted section
     * leaves that namespace as it was. `latest` is a friendly alias for the `*` constraint.
     *
     * @param array<string, mixed> $current
     * @param array{libraries?: array<string, string>, librariesDev?: array<string, string>, plugins?: array<string, string>, themes?: array<string, string>} $intent
     * @return array<string, mixed>
     */
    private function renderComposerJson(array $current, array $intent): array
    {
        $require = Narrow::stringMap($current['require'] ?? []);

        if (isset($intent['libraries'])) {
            foreach (array_keys($require) as $name) {
                $name = (string) $name;
                if (!str_starts_with($name, 'wpackagist-')) {
                    unset($require[$name]);
                }
            }
            foreach ($intent['libraries'] as $name => $constraint) {
                $require[(string) $name] = (string) $constraint;
            }
        }

        $require = $this->applyWpackagistSection($require, $intent['plugins'] ?? null, 'wpackagist-plugin/');
        $require = $this->applyWpackagistSection($require, $intent['themes'] ?? null, 'wpackagist-theme/');

        // `librariesDev` is the whole `require-dev` map: sent by a local environment only, so a
        // development library stays out of `require` and a pull gives it back where it was. The
        // other sections carry it too (for a plugin from before `librariesDev`): take it out.
        if (isset($intent['librariesDev'])) {
            $require                = array_diff_key($require, $intent['librariesDev']);
            $current['require-dev'] = $intent['librariesDev'];
        }

        ksort($require);

        $current['require'] = $require;

        return $this->environment->applyScaffold($current);
    }

    /**
     * @param array<string, string> $requireMap
     * @param array<string, string>|null $section
     * @return array<string, string>
     */
    private function applyWpackagistSection(array $requireMap, ?array $section, string $prefix): array
    {
        if ($section === null) {
            return $requireMap;
        }

        foreach (array_keys($requireMap) as $name) {
            if (str_starts_with((string) $name, $prefix)) {
                unset($requireMap[$name]);
            }
        }

        foreach ($section as $slug => $version) {
            $requireMap[$prefix . $slug] = $version === 'latest' ? '*' : (string) $version;
        }

        return $requireMap;
    }

    /**
     * @param array<string, string> $newRequire
     * @return array<string, string> vendorName => staged directory path, one per force-takeover
     */
    private function handleCollisions(array $newRequire, ?string $previousLock, bool $force): array
    {
        $lockedNames = $this->lockedPackageNames($previousLock);
        $collisions  = [];
        $staged      = [];

        foreach (array_keys($newRequire) as $name) {
            $name = (string) $name;
            if (!str_starts_with($name, 'wpackagist-')) {
                continue;
            }

            if (in_array($name, $lockedNames, true) || !$this->environment->managedDirExists($name)) {
                continue;
            }

            if ($force) {
                $stagedPath = $this->environment->stageManagedDir($name);
                if ($stagedPath !== null) {
                    $staged[$name] = $stagedPath;
                }

                continue;
            }

            $slug         = substr($name, (int) strpos($name, '/') + 1);
            $collisions[] = [
                'slug'             => $slug,
                'type'             => str_starts_with($name, 'wpackagist-theme/') ? 'theme' : 'plugin',
                'path'             => (string) $this->environment->managedPackageDir($name),
                'installedVersion' => '',
            ];
        }

        // $collisions and $staged are never both non-empty: every match in the loop above goes
        // to one or the other depending on the single $force flag for this whole call.
        if ($collisions !== []) {
            throw new UnmanagedPackageException($collisions);
        }

        return $staged;
    }

    /** @return list<string> */
    private function lockedPackageNames(?string $lock): array
    {
        return array_keys($this->parseLockedPackages($lock));
    }

    /**
     * Package name to locked version, or null when the lock entry has no version (lets
     * lockedPackageNames() still count it as locked without inventing a fake version for it).
     *
     * @return array<string, string|null>
     */
    private function parseLockedPackages(?string $lock): array
    {
        if ($lock === null) {
            return [];
        }

        $data = json_decode($lock, true);
        if (!is_array($data)) {
            return [];
        }

        $versions = [];
        foreach ([...(array) ($data['packages'] ?? []), ...(array) ($data['packages-dev'] ?? [])] as $package) {
            if (is_array($package) && isset($package['name'])) {
                $versions[Narrow::string($package['name'])] = isset($package['version']) ? Narrow::string($package['version']) : null;
            }
        }

        return $versions;
    }
}
