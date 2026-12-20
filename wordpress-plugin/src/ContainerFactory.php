<?php

declare(strict_types=1);

namespace Loopress;

use DI\Container;
use DI\ContainerBuilder;
use Loopress\Shared\DirectoryGuard;
use Symfony\Component\Filesystem\Filesystem;

/**
 * Single composition root for the plugin's PHP-DI container. Compilation skips PHP-DI's
 * reflection-based autowiring on every request; only worth paying the file-write cost
 * outside WP_DEBUG, where a developer actively changing wiring would otherwise need to
 * clear a stale compiled container by hand.
 */
final class ContainerFactory
{
    // A class name of our own: php-di's default `CompiledContainer` is global, so a second plugin
    // compiling php-di with the default name would redeclare it.
    public const string COMPILED_CLASS = 'LoopressCompiledContainer';

    /** @param array<string, mixed> $definitions */
    public static function create(array $definitions): Container
    {
        if (!defined('WP_DEBUG') || !WP_DEBUG) {
            // Compilation writes to disk on first boot; some hosts won't let the webserver
            // user write there (e.g. plugin files installed as a different user), which
            // throws from deep inside PHP-DI. That's fine to lose the perf optimization
            // over, but plugins_loaded runs this on every single request, so an uncaught
            // exception here would fatal the whole site, wp-login.php included, not just
            // Loopress: never let that failure escape.
            try {
                $builder = new ContainerBuilder();
                $builder->addDefinitions($definitions);
                $builder->enableCompilation(self::prepareCacheDir(self::cacheBase(), self::cacheKey($definitions)), self::COMPILED_CLASS);

                return $builder->build();
            } catch (\Throwable) { // phpcs:ignore Generic.CodeAnalysis.EmptyStatement.DetectedCatch -- falls through to the uncompiled build below
            }
        }

        $builder = new ContainerBuilder();
        $builder->addDefinitions($definitions);

        return $builder->build();
    }

    /** Written in the cache base: the compiled container is a class file, never meant to be requested. */
    public const string HTACCESS = <<<'HTACCESS'
        # Loopress: compiled dependency container, not meant to be reached over HTTP.
        # Updated by Loopress. To manage this file yourself, remove the line above.
        <IfModule mod_authz_core.c>
          Require all denied
        </IfModule>
        <IfModule !mod_authz_core.c>
          Order allow,deny
          Deny from all
        </IfModule>

        HTACCESS;

    /**
     * The folder name of one compiled container: the plugin version and the time its files were
     * written, plus a hash of the definition ids. Both editions ship the same version but
     * different definitions (Full adds its own), so each gets its own folder instead of reusing
     * the other's compiled file.
     *
     * @param array<string, mixed> $definitions
     */
    public static function cacheKey(array $definitions, ?string $version = null): string
    {
        $ids = array_map('strval', array_keys($definitions));
        sort($ids);

        return ($version ?? self::version()) . '-' . substr(hash('sha256', implode("\n", $ids)), 0, 12);
    }

    /**
     * The compiled container's folder for one plugin version. php-di reuses a compiled file
     * whenever it exists, so a folder shared across versions would keep the previous version's
     * container after an upgrade. The first boot of a version (no compiled file yet) prunes every
     * other entry of $base: older version folders and the unversioned CompiledContainer.php of
     * releases before this one.
     */
    public static function prepareCacheDir(string $base, string $version): string
    {
        $dir = $base . '/' . $version;
        if (is_file($dir . '/' . self::COMPILED_CLASS . '.php')) {
            return $dir;
        }

        $entries = glob($base . '/*');
        $stale   = array_values(array_filter($entries === false ? [] : $entries, static fn(string $entry): bool => $entry !== $dir));
        try {
            (new Filesystem())->remove($stale);
        } catch (\Throwable) { // phpcs:ignore Generic.CodeAnalysis.EmptyStatement.DetectedCatch -- a stale folder left behind only costs disk space
        }
        self::guard($base);

        return $dir;
    }

    /**
     * Anti-listing index.php and a deny-all .htaccess in the cache base: a direct request to the
     * compiled class fatals (its parent class is not loaded) and logs an error on every hit.
     * Written once per compilation, so it never costs a request that reuses the compiled file.
     */
    private static function guard(string $base): void
    {
        try {
            (new Filesystem())->mkdir($base);
            DirectoryGuard::writeIndexIfMissing($base . '/');
            DirectoryGuard::writeHtaccess($base . '/', self::HTACCESS);
        } catch (\Throwable) { // phpcs:ignore Generic.CodeAnalysis.EmptyStatement.DetectedCatch -- same as the compilation itself, an unwritable folder is not fatal
        }
    }

    private static function cacheBase(): string
    {
        // Mirrors Dependencies\Infrastructure\LoopressEnvironment's own wp-content/loopress/:
        // wp-content/ is expected to be writable by the webserver (uploads, caches, ...),
        // unlike the plugin's own directory, which a real install may have extracted as a
        // different user (e.g. `wp plugin install` run as root).
        return defined('WP_CONTENT_DIR')
            ? WP_CONTENT_DIR . '/loopress/container-cache'
            : sys_get_temp_dir() . '/loopress-container-cache';
    }

    /**
     * The plugin version, plus the time this build's files were written: a build installed over
     * another of the same version (a CI run over the released zip, a reinstall) must not reuse a
     * container compiled for other constructors.
     */
    private static function version(): string
    {
        $version   = defined('LOOPRESS_VERSION') ? (string) preg_replace('/[^A-Za-z0-9._-]/', '', LOOPRESS_VERSION) : '';
        $writtenAt = filemtime(__FILE__);

        return ($version !== '' ? $version : 'dev') . ($writtenAt === false ? '' : '.' . $writtenAt);
    }
}
