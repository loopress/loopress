<?php

declare(strict_types=1);

namespace Loopress\Logs;

/**
 * The profile logs, in wp-content/loopress/logs/: profile.php for slow and failed requests,
 * profile-sample.php for sampled ones, so the sample never pushes the slow ones out.
 *
 * Files of their own rather than debug.log: WordPress never caps nor rotates debug.log, and a
 * sampled profile would grow it for good. These rotate at MAX_LOG_BYTES (one previous file kept
 * each), are readable whatever WP_DEBUG_LOG says, and start with `<?php exit; ?>` so opening one
 * in a browser shows nothing. An append, never the database: profiling matters most when MySQL is
 * the bottleneck.
 */
final class ProfileLog
{
    // Per log: two files of this size at most, the current one and the previous.
    public const int MAX_LOG_BYTES = 5 * 1024 * 1024;

    // Past this, the rotation failed (a folder PHP may not write in) and the log stops growing. The
    // margin leaves room for the lines written while another request rotates.
    public const int STOP_BYTES = self::MAX_LOG_BYTES + 512 * 1024;

    // Opened by a browser, the file runs this line and stops: the lines below are never served.
    public const string LOG_GUARD = "<?php exit; ?>\n";

    public static function logPath(): string
    {
        return WP_CONTENT_DIR . '/loopress/logs/profile.php';
    }

    public static function samplePath(): string
    {
        return WP_CONTENT_DIR . '/loopress/logs/profile-sample.php';
    }

    /**
     * The previous and current files, oldest first, opened under the rotation lock: one rotating in
     * between would leave the reader without the file that was current.
     *
     * @return list<resource>
     */
    public static function open(string $path): array
    {
        $base = substr($path, 0, -4);
        // Without the lock (a folder PHP may not write in) nothing rotates either.
        $lock = @fopen($base . '.lock', 'c'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen, WordPress.PHP.NoSilencedErrors.Discouraged -- the same lock file as rotate()
        if ($lock !== false) {
            flock($lock, LOCK_SH);
        }

        $handles = [];
        foreach ([$base . '.1.php', $path] as $file) {
            $handle = is_file($file) && is_readable($file) ? fopen($file, 'rb') : false; // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen -- read line by line, WP_Filesystem reads whole files
            if ($handle !== false) {
                $handles[] = $handle;
            }
        }

        if ($lock !== false) {
            fclose($lock); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above, releases the lock
        }

        return $handles;
    }

    /**
     * A failure to write must never break the request it describes.
     *
     * @param null|callable(int): void $onRotated called once per rotation, under its lock, with the seconds the full file covered
     */
    public static function append(string $path, string $line, ?callable $onRotated = null): void
    {
        $dir = dirname($path);
        if (!is_dir($dir) && !wp_mkdir_p($dir)) {
            return;
        }

        $size = is_file($path) ? (int) filesize($path) : 0;
        if ($size >= self::MAX_LOG_BYTES) {
            self::rotate($path, $onRotated);
        }

        $file = @fopen($path, 'a'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen, WordPress.PHP.NoSilencedErrors.Discouraged -- an append to a local file on shutdown, where WP_Filesystem is not set up; an unwritable folder must not break the request
        if ($file === false) {
            return;
        }

        // Under the lock, on the open file itself: each line goes in whole, and whoever writes
        // first into a new file writes the guard. A size read before the lock can be the size of
        // the file another request has just rotated away, and the new one would have no guard.
        if (flock($file, LOCK_EX)) {
            $size = max(0, fstat($file)['size'] ?? 0);
            if ($size < self::STOP_BYTES) {
                $data = ($size === 0 ? self::LOG_GUARD : '') . $line . "\n";
                if (@fwrite($file, $data) !== strlen($data)) { // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fwrite, WordPress.PHP.NoSilencedErrors.Discouraged -- same append; a full disk must not break the request
                    // Full disk: half a guard would protect nothing, and half a line would spoil the next.
                    ftruncate($file, $size); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_ftruncate -- same open file, under the same lock
                }
            }
        }
        fclose($file); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above, releases the lock
    }

    /**
     * Moves the full file to <name>.1.php, once. Several requests see the cap crossed at the same
     * moment: without the lock, each renames in turn and the last one overwrites the full previous
     * file with the few lines written since. The one that gets the lock rotates, after checking the
     * file is still full; the others skip rotating and append to whichever file is current.
     *
     * @param null|callable(int): void $onRotated
     */
    private static function rotate(string $path, ?callable $onRotated): void
    {
        $lock = @fopen(substr($path, 0, -4) . '.lock', 'c'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen, WordPress.PHP.NoSilencedErrors.Discouraged -- a lock file next to the log, WP_Filesystem has no flock()
        if ($lock === false) {
            return;
        }

        if (flock($lock, LOCK_EX | LOCK_NB)) {
            clearstatcache(true, $path);
            if (is_file($path) && filesize($path) >= self::MAX_LOG_BYTES) {
                $started = $onRotated === null ? null : self::firstLineTime($path);
                $renamed = @rename($path, substr($path, 0, -4) . '.1.php'); // phpcs:ignore WordPress.WP.AlternativeFunctions.rename_rename, WordPress.PHP.NoSilencedErrors.Discouraged -- an atomic local rename outside wp-admin, where WP_Filesystem is not set up
                if ($renamed && $onRotated !== null && $started !== null) {
                    $onRotated(max(0, time() - $started));
                }
            }
            flock($lock, LOCK_UN);
        }
        fclose($lock); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above
    }

    // Null for a file whose first line can't be read.
    public static function firstLineTime(string $path): ?int
    {
        // Far more than one line: a record caps its lists.
        $start  = (string) @file_get_contents($path, false, null, strlen(self::LOG_GUARD), 65536); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents, WordPress.PHP.NoSilencedErrors.Discouraged -- the start of a local file on shutdown, where WP_Filesystem is not set up; unreadable only skips the rate adjustment
        $record = json_decode(explode("\n", $start, 2)[0], true);
        $time   = is_array($record) && is_string($record['time'] ?? null) ? strtotime($record['time']) : false;

        return $time === false ? null : $time;
    }
}
