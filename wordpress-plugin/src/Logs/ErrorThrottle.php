<?php

declare(strict_types=1);

namespace Loopress\Logs;

/**
 * A hook that throws on every request must not fill the log and push the slow requests out: a line
 * written only for an error is written at most once a minute per file.
 *
 * In a file next to the logs, never the database: it runs on every request of a broken site.
 */
final class ErrorThrottle
{
    private const int INTERVAL = 60;

    public static function path(): string
    {
        return WP_CONTENT_DIR . '/loopress/logs/errors-seen.php';
    }

    /**
     * True when one of the files has had no line in the last minute, and counts this one for all.
     *
     * @param list<string> $files
     * @param int|null $now read once the lock is held when null, so that no line is newer than it
     */
    public static function allows(array $files, ?int $now = null): bool
    {
        $dir = dirname(self::path());
        if ($files === [] || (!is_dir($dir) && !wp_mkdir_p($dir))) {
            return false;
        }

        $handle = @fopen(self::path(), 'c+'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen, WordPress.PHP.NoSilencedErrors.Discouraged -- flock() needs a real handle; an unwritable folder must not break the request
        if ($handle === false) {
            return false;
        }

        $allowed = false;
        // Two requests failing at once: the second one waits, then sees the first one's time.
        if (flock($handle, LOCK_EX)) {
            $now ??= time();
            // Older ones no longer matter: the file stays as small as what fails right now.
            $recent  = array_filter(self::read($handle), static fn(int $at): bool => $at <= $now && $now - $at < self::INTERVAL);
            $allowed = array_diff($files, array_map('strval', array_keys($recent))) !== [];
            if ($allowed) {
                self::write($handle, array_fill_keys($files, $now) + $recent);
            }
        }
        fclose($handle); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above, releases the lock

        return $allowed;
    }

    /**
     * @param resource $handle
     * @return array<array-key, int>
     */
    private static function read($handle): array
    {
        $content = (string) stream_get_contents($handle);
        $times   = json_decode(substr($content, strlen(ProfileLog::LOG_GUARD)), true);

        return is_array($times) ? array_filter($times, 'is_int') : [];
    }

    /**
     * @param resource $handle
     * @param array<array-key, int> $times
     */
    private static function write($handle, array $times): void
    {
        ftruncate($handle, 0); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_ftruncate -- same open file, under its lock
        rewind($handle);
        // JSON_HEX_TAG as in the logs: nothing after the guard line can open a PHP tag.
        $data = ProfileLog::LOG_GUARD . (string) wp_json_encode($times, JSON_HEX_TAG | JSON_INVALID_UTF8_SUBSTITUTE);
        @fwrite($handle, $data); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fwrite, WordPress.PHP.NoSilencedErrors.Discouraged -- same open file; a full disk must not break the request
    }
}
