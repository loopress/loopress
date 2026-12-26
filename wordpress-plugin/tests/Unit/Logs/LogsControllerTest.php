<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Brain\Monkey\Functions;
use Loopress\Logs\LogsController;
use Loopress\Logs\RequestLog;
use Loopress\Logs\SqlQueries;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

final class LogsControllerTest extends BrainMonkeyTestCase
{
    private string $file;

    protected function setUp(): void
    {
        parent::setUp();
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', sys_get_temp_dir() . '/loopress-logs-test-' . getmypid());
        }
        $this->file = (string) tempnam(sys_get_temp_dir(), 'loopress-log');
        // No site token saved.
        Functions\when('get_option')->justReturn('');
    }

    protected function tearDown(): void
    {
        unlink($this->file);
        parent::tearDown();
    }

    public function testASmallFileIsReadWhole(): void
    {
        file_put_contents($this->file, "first\n\nsecond\n");

        self::assertSame(['first', 'second'], (new LogsController())->lines($this->file));
    }

    public function testAHugeFileIsReadFromItsEndWithoutTheCutLine(): void
    {
        file_put_contents($this->file, str_repeat("old line\n", 70_000) . "last line\n");

        $lines = (new LogsController())->lines($this->file);

        self::assertSame('last line', end($lines));
        self::assertLessThan(70_000, count($lines));
        self::assertSame(['old line', 'last line'], array_values(array_unique($lines)));
    }

    // A key cut at both ends: no BEGIN in the window, and no END anywhere.
    public function testKeyLinesLeftAtTheStartOfACutWindowAreDropped(): void
    {
        $body  = str_repeat('MIIEowIB', 8);
        $entry = '[25-Dec-2026 10:00:00 UTC] ';
        file_put_contents($this->file, "old line\n{$body}\n{$entry}{$body}\n{$entry}next\n{$body}\n");
        $size = (int) filesize($this->file);

        // Only there: elsewhere such a line is not known to be a key.
        self::assertSame([$entry . 'next', $body], (new LogsController())->lines($this->file, $size - 9));
        clearstatcache();
        self::assertSame(['old line', $body, $entry . $body, $entry . 'next', $body], (new LogsController())->lines($this->file));
    }

    public function testTheRestOfACutEntryIsDroppedFromADatedLog(): void
    {
        $entry = '[25-Dec-2026 10:00:00 UTC] ';
        $tail  = "('opaque-value') made by f\n{$entry}next\n";
        file_put_contents($this->file, "{$entry}WordPress database error Oops for query INSERT INTO t VALUES\n{$tail}");

        self::assertSame([$entry . 'next'], (new LogsController())->lines($this->file, strlen($tail)));

        // Even when nothing else is in the window.
        file_put_contents($this->file, "{$entry}WordPress database error Oops for query INSERT INTO t VALUES\n('opaque-value')\n");
        clearstatcache();
        self::assertSame([], (new LogsController())->lines($this->file, 17));
    }

    public function testTheRestOfAnEntryIsDroppedFromALogOneByteLargerThanTheWindow(): void
    {
        $entry = '[25-Dec-2026 10:00:00 UTC] ';
        file_put_contents($this->file, "{$entry}WordPress database error Oops for query INSERT INTO t VALUES\n('opaque-value') made by f\n{$entry}next\n");

        self::assertSame([$entry . 'next'], (new LogsController())->lines($this->file, (int) filesize($this->file) - 1));
    }

    public function testALongCutEntryIsDroppedQuickly(): void
    {
        $entry = '[25-Dec-2026 10:00:00 UTC] ';
        file_put_contents($this->file, "{$entry}first\n" . str_repeat("\n", 300_000) . "{$entry}next\n");

        $start = microtime(true);
        self::assertSame([$entry . 'next'], (new LogsController())->lines($this->file, 300_000));
        // Dropped one by one, these lines take many seconds.
        self::assertLessThan(2.0, microtime(true) - $start);
    }

    public function testTheLinesAreRedactedBeforeTheyLeaveTheSite(): void
    {
        $token = 'lps_site_' . str_repeat('ab', 16);
        Functions\when('get_option')->justReturn($token);
        file_put_contents($this->file, "sent {$token}\nto jane@example.test\n");

        self::assertSame(['sent [redacted: site-token]', 'to [redacted: email]'], (new LogsController())->lines($this->file));
    }

    public function testDebugModeIsTurnedOnForALimitedTimeAndOffAgain(): void
    {
        $saved = 0;
        Functions\when('update_option')->alias(static function (string $name, int $value) use (&$saved): bool {
            self::assertSame(SqlQueries::DEBUG_OPTION, $name);
            $saved = $value;
            return true;
        });
        Functions\when('get_option')->alias(static function () use (&$saved): int {
            return $saved;
        });

        $request = new \WP_REST_Request('PUT', '/loopress/v1/logs/debug');
        $request->set_param('enabled', true);
        $response = (new LogsController())->updateDebug($request);
        self::assertSame(200, $response->status);
        self::assertEqualsWithDelta(time() + SqlQueries::DEBUG_SECONDS, $saved, 2);
        $data = $response->data;
        self::assertIsArray($data);
        // The clock can tick between the two.
        self::assertEqualsWithDelta($saved - time(), $data['secondsLeft'], 2);
        unset($data['secondsLeft']);
        self::assertSame(['until' => $saved, 'locked' => false, 'timed' => false], $data);

        $request->set_param('enabled', false);
        self::assertSame(['until' => null, 'secondsLeft' => null, 'locked' => false, 'timed' => false], (new LogsController())->updateDebug($request)->data);
        self::assertSame(0, $saved);
    }

    public function testAWindowThatStartsOnALineKeepsIt(): void
    {
        file_put_contents($this->file, "one\ntwo\nthree\n");

        self::assertSame(['two', 'three'], (new LogsController())->lines($this->file, 10));
        self::assertSame(['three'], (new LogsController())->lines($this->file, 9));
        self::assertSame(['one', 'two', 'three'], (new LogsController())->lines($this->file, 14));
    }

    public function testARenewalThatIsNotSavedIsAnError(): void
    {
        Functions\when('update_option')->justReturn(false);
        Functions\when('get_option')->justReturn(time() + 60); // the session already running

        $request = new \WP_REST_Request('PUT', '/loopress/v1/logs/debug');
        $request->set_param('enabled', true);
        self::assertSame(500, (new LogsController())->updateDebug($request)->status);
    }

    public function testTheThresholdIsSavedAndTurnedOff(): void
    {
        $saved = 500;
        Functions\when('update_option')->alias(static function (string $name, mixed $value) use (&$saved): bool {
            self::assertSame(RequestLog::THRESHOLD_OPTION, $name);
            $saved = $value;
            return true;
        });
        Functions\when('get_option')->alias(static function () use (&$saved): mixed {
            return $saved;
        });

        $request = new \WP_REST_Request('PUT', '/loopress/v1/logs/threshold');
        $request->set_param('threshold', 1000);
        self::assertSame(['threshold' => 1000.0, 'locked' => false], (new LogsController())->updateThreshold($request)->data);

        $request->set_param('threshold', 'off');
        self::assertSame(['threshold' => 'off', 'locked' => false], (new LogsController())->updateThreshold($request)->data);
        self::assertSame('off', $saved);
    }

    // Its own process: a constant can't be undefined for the next test.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testTheThresholdIsLockedByTheConstant(): void
    {
        define('LOOPRESS_PROFILE', 200);
        Functions\expect('update_option')->never();

        $request = new \WP_REST_Request('PUT', '/loopress/v1/logs/threshold');
        $request->set_param('threshold', 'off');
        self::assertSame(409, (new LogsController())->updateThreshold($request)->status);
    }

    public function testOnAMultisiteOnlyTheNetworkAdministratorReadsTheLogs(): void
    {
        $allowed = null;
        Functions\when('register_rest_route')->alias(static function (string $_namespace, string $route, array $args) use (&$allowed): bool {
            if ($route === '/logs') {
                $allowed = $args['permission_callback'];
            }
            return true;
        });
        Functions\when('current_user_can')->alias(static fn(string $capability): bool => $capability === 'manage_options');
        (new LogsController())->register_routes();

        self::assertIsCallable($allowed);

        Functions\when('is_multisite')->justReturn(false);
        self::assertTrue($allowed());
        Functions\when('is_multisite')->justReturn(true);
        self::assertFalse($allowed());
    }

    // With debug.log a link to the PHP log, the file is listed once, under `php`.
    public function testTheAnswerSaysWhichSourceHoldsTheDebugLog(): void
    {
        Functions\when('wp_upload_dir')->justReturn(['basedir' => sys_get_temp_dir()]);
        if (!is_dir(WP_CONTENT_DIR)) {
            mkdir(WP_CONTENT_DIR);
        }
        $debug = WP_CONTENT_DIR . '/debug.log';
        symlink($this->file, $debug);
        $previous = (string) ini_set('error_log', $this->file); // phpcs:ignore WordPress.PHP.IniSet.Risky -- the PHP log is what error_log points at, restored right after

        try {
            $data = (array) (new LogsController())->read(self::createStub(\WP_REST_Request::class))->get_data();
        } finally {
            ini_set('error_log', $previous); // phpcs:ignore WordPress.PHP.IniSet.Risky -- the PHP log is what error_log points at, restored right after
            unlink($debug);
        }

        self::assertSame('php', $data['debugLogSource'] ?? null);
    }

    // `lps logs --since 10m` counts from the site's clock.
    public function testTheAnswerCarriesTheClockOfTheSite(): void
    {
        Functions\when('wp_upload_dir')->justReturn(['basedir' => sys_get_temp_dir()]);
        $request = self::createStub(\WP_REST_Request::class);
        $before = time();

        $data = (array) (new LogsController())->read($request)->get_data();

        self::assertGreaterThanOrEqual($before, $data['now'] ?? 0);
        self::assertLessThanOrEqual(time(), $data['now'] ?? 0);
    }

    // WordPress answers 403 to a user the permission callback refuses.
    public function testAnEditorCannotReadThePerformanceSums(): void
    {
        $allowed = null;
        Functions\when('register_rest_route')->alias(static function (string $_namespace, string $route, array $args) use (&$allowed): bool {
            if ($route === '/performance') {
                $allowed = $args['permission_callback'];
            }
            return true;
        });
        Functions\when('current_user_can')->alias(static fn(string $capability): bool => $capability === 'edit_posts');
        Functions\when('is_multisite')->justReturn(false);
        (new LogsController())->register_routes();

        self::assertIsCallable($allowed);
        self::assertFalse($allowed());
    }

    public function testAnAgeCountsFromTheClockOfTheSite(): void
    {
        $request = self::createStub(\WP_REST_Request::class);
        $request->method('get_param')->willReturnMap([['since', '600s']]);
        $before = time();

        $data = (array) (new LogsController())->performance($request)->get_data();

        self::assertGreaterThanOrEqual($before - 600, $data['since'] ?? 0);
        self::assertLessThanOrEqual(time() - 600, $data['since'] ?? 0);
    }
}
