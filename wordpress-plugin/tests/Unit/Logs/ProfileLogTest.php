<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Loopress\Logs\ProfileLog;
use Loopress\Tests\Stubs\FullDiskStream;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

final class ProfileLogTest extends BrainMonkeyTestCase
{
    // Real processes: the race is between a size read and a rename, one process can't show it.
    public function testEveryFileStartsWithTheGuardWhenConcurrentRequestsRotateIt(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path = $dir . '/profile.php';
        $code = 'require $argv[1]; for ($i = 0; $i < 800; $i++) { Loopress\Logs\ProfileLog::append($argv[2], str_repeat("j", 8000)); }';

        $processes = [];
        for ($i = 0; $i < 12; $i++) {
            $pipes = [];
            $processes[] = proc_open([PHP_BINARY, '-r', $code, '--', dirname(__DIR__, 3) . '/src/Logs/ProfileLog.php', $path], [], $pipes);
        }
        foreach ($processes as $process) {
            self::assertIsResource($process);
            self::assertSame(0, proc_close($process));
        }

        self::assertFileExists($dir . '/profile.1.php');
        foreach ([$path, $dir . '/profile.1.php'] as $file) {
            self::assertSame(ProfileLog::LOG_GUARD, file_get_contents($file, false, null, 0, strlen(ProfileLog::LOG_GUARD)));
            unlink($file);
        }
        unlink($dir . '/profile.lock');
        rmdir($dir);
    }

    public function testTheLogFileIsGuardedAndRotatesAtItsCap(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path = $dir . '/profile.php';

        ProfileLog::append($path, 'first');
        ProfileLog::append($path, 'second');
        self::assertSame(ProfileLog::LOG_GUARD . "first\nsecond\n", file_get_contents($path));

        file_put_contents($path, str_repeat('x', ProfileLog::MAX_LOG_BYTES));
        ProfileLog::append($path, 'after rotation');

        self::assertSame(ProfileLog::LOG_GUARD . "after rotation\n", file_get_contents($path));
        self::assertSame(ProfileLog::MAX_LOG_BYTES, filesize($dir . '/profile.1.php'));

        unlink($path);
        unlink($dir . '/profile.1.php');
        unlink($dir . '/profile.lock');
        rmdir($dir);
    }

    public function testARotationAfterOpeningLosesNoFile(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path = $dir . '/profile.php';
        $full = str_repeat('x', ProfileLog::MAX_LOG_BYTES);
        file_put_contents($dir . '/profile.1.php', 'previous');
        file_put_contents($path, $full);

        $handles = ProfileLog::open($path);
        ProfileLog::append($path, 'after rotation');
        $read = array_map(static fn($handle): string => (string) stream_get_contents($handle), $handles);
        array_map(fclose(...), $handles);

        self::assertSame(['previous', $full], $read);

        unlink($path);
        unlink($dir . '/profile.1.php');
        unlink($dir . '/profile.lock');
        rmdir($dir);
    }

    public function testAnUnreadableFullLogStillRotates(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path = $dir . '/profile-sample.php';
        file_put_contents($path, str_repeat('x', ProfileLog::MAX_LOG_BYTES));
        chmod($path, 0o200);
        if (is_readable($path)) {
            unlink($path);
            rmdir($dir);
            self::markTestSkipped('This user reads every file (root).');
        }
        $rotations = 0;

        // PHPUnit fails on the warning an unsilenced read raises.
        ProfileLog::append($path, 'after rotation', static function () use (&$rotations): void {
            $rotations++;
        });

        self::assertSame(0, $rotations);
        self::assertSame(ProfileLog::LOG_GUARD . "after rotation\n", file_get_contents($path));
        unlink($path);
        unlink($dir . '/profile-sample.1.php');
        unlink($dir . '/profile-sample.lock');
        rmdir($dir);
    }

    // Real processes that all saw the log full: only the one that rotates reports it.
    public function testRequestsRotatingAtOnceReportOneRotation(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path  = $dir . '/profile-sample.php';
        $first = json_encode(['time' => gmdate('Y-m-d\\TH:i:s\\Z', time() - 3600)]);
        file_put_contents($path, ProfileLog::LOG_GUARD . $first . "\n" . str_repeat("x\n", intdiv(ProfileLog::MAX_LOG_BYTES, 2)));
        $code = 'require $argv[1]; while (microtime(true) < (float) $argv[3]) {} Loopress\Logs\ProfileLog::append($argv[2], "{}", static function (int $seconds) use ($argv): void { file_put_contents($argv[2] . ".rotations", $seconds . "\n", FILE_APPEND); });';

        $processes = [];
        $start     = (string) (microtime(true) + 0.5);
        for ($i = 0; $i < 12; $i++) {
            $pipes       = [];
            $processes[] = proc_open([PHP_BINARY, '-r', $code, '--', dirname(__DIR__, 3) . '/src/Logs/ProfileLog.php', $path, $start], [], $pipes);
        }
        foreach ($processes as $process) {
            self::assertIsResource($process);
            self::assertSame(0, proc_close($process));
        }

        $rotations = file($path . '.rotations', FILE_IGNORE_NEW_LINES);
        self::assertIsArray($rotations);
        self::assertCount(1, $rotations);
        self::assertEqualsWithDelta(3600, (int) $rotations[0], 10);

        foreach ([$path, $path . '.rotations', $dir . '/profile-sample.1.php', $dir . '/profile-sample.lock'] as $file) {
            unlink($file);
        }
        rmdir($dir);
    }

    public function testAFullLogThatCannotRotateStopsGrowing(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path = $dir . '/profile.php';
        // A folder in the way of profile.1.php: the rename fails.
        mkdir($dir . '/profile.1.php');
        file_put_contents($path, str_repeat('x', ProfileLog::STOP_BYTES));

        ProfileLog::append($path, 'one more');
        clearstatcache();
        self::assertSame(ProfileLog::STOP_BYTES, filesize($path));

        rmdir($dir . '/profile.1.php');
        unlink($path);
        unlink($dir . '/profile.lock');
        rmdir($dir);
    }

    public function testAWriteCutByAFullDiskLeavesNoHalfGuardNorHalfLine(): void
    {
        stream_wrapper_register('fulldisk', FullDiskStream::class);
        FullDiskStream::$content = '';

        FullDiskStream::$room = 5;
        ProfileLog::append('fulldisk://logs/profile.php', '{"a":1}');
        self::assertSame('', FullDiskStream::$content);

        FullDiskStream::$room = 26;
        ProfileLog::append('fulldisk://logs/profile.php', '{"a":1}');
        ProfileLog::append('fulldisk://logs/profile.php', '{"b":2}');
        self::assertSame(ProfileLog::LOG_GUARD . "{\"a\":1}\n", FullDiskStream::$content);

        stream_wrapper_unregister('fulldisk');
    }
}
