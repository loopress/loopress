<?php

declare(strict_types=1);

namespace Loopress\Infrastructure;

/**
 * Drops PHP files the plugin just wrote, replaced or deleted from OPcache. Without it a host
 * with `opcache.validate_timestamps=0` (or a `revalidate_freq` window) keeps running the old
 * copy: a removed or rolled back hook would stay live. A no-op when OPcache is absent or off.
 */
final class OpcacheInvalidator
{
    /** @var (\Closure(string): void)|null */
    private static ?\Closure $recorder = null;
    private static bool $enabledForTests = true;

    /**
     * Test seam: OPcache is off under the CLI, so a test swaps the real call for a recorder.
     * @psalm-api
     *
     * Pass null to restore it. $enabled stands for OPcache being on.
     *
     * @param (\Closure(string): void)|null $recorder
     */
    public static function recordWith(?\Closure $recorder, bool $enabled = true): void
    {
        self::$recorder        = $recorder;
        self::$enabledForTests = $enabled;
    }

    /** Invalidates one file, whether it still exists or was just removed. */
    public static function file(string $path): void
    {
        if (!str_ends_with($path, '.php') || !self::enabled()) {
            return;
        }

        if (self::$recorder !== null) {
            (self::$recorder)($path);
            return;
        }

        opcache_invalidate($path, true);
    }

    /** @param iterable<string> $paths */
    public static function files(iterable $paths): void
    {
        foreach ($paths as $path) {
            self::file($path);
        }
    }

    /**
     * Every `.php` file under a directory, to be taken before a swap removes it.
     *
     * @return list<string>
     */
    public static function phpFilesIn(string $dir): array
    {
        if (!is_dir($dir) || !self::enabled()) {
            return [];
        }

        $paths    = [];
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS));
        /** @var \SplFileInfo $entry */
        foreach ($iterator as $entry) {
            if ($entry->isFile() && $entry->getExtension() === 'php') {
                $paths[] = $entry->getPathname();
            }
        }

        return $paths;
    }

    /**
     * After a directory swap: the files that were live before ($before, from phpFilesIn() taken
     * ahead of the swap) and those live now.
     *
     * @param list<string> $before
     */
    public static function swapped(string $dir, array $before): void
    {
        self::files($before);
        self::files(self::phpFilesIn($dir));
    }

    private static function enabled(): bool
    {
        if (self::$recorder !== null) {
            return self::$enabledForTests;
        }

        if (!function_exists('opcache_invalidate') || !function_exists('opcache_get_status')) {
            return false;
        }

        $status = opcache_get_status(false);

        return is_array($status) && ($status['opcache_enabled'] ?? false) === true;
    }
}
