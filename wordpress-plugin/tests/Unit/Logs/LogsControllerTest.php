<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Brain\Monkey\Functions;
use Loopress\Logs\LogsController;
use Loopress\Shared\Profiler;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

final class LogsControllerTest extends BrainMonkeyTestCase
{
    private string $file;

    protected function setUp(): void
    {
        parent::setUp();
        $this->file = (string) tempnam(sys_get_temp_dir(), 'loopress-log');
    }

    protected function tearDown(): void
    {
        unlink($this->file);
        parent::tearDown();
    }

    public function testASmallFileIsReadWhole(): void
    {
        file_put_contents($this->file, "first\n\nsecond\n");

        self::assertSame(['first', 'second'], (new LogsController())->tail($this->file));
    }

    public function testAHugeFileIsReadFromItsEndWithoutTheCutLine(): void
    {
        file_put_contents($this->file, str_repeat("old line\n", 70_000) . "last line\n");

        $lines = (new LogsController())->tail($this->file);

        self::assertSame('last line', end($lines));
        self::assertLessThan(70_000, count($lines));
        self::assertSame(['old line', 'last line'], array_values(array_unique($lines)));
    }

    public function testDebugModeIsTurnedOnForALimitedTimeAndOffAgain(): void
    {
        $saved = 0;
        Functions\when('update_option')->alias(static function (string $name, int $value) use (&$saved): bool {
            self::assertSame(Profiler::DEBUG_OPTION, $name);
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
        self::assertEqualsWithDelta(time() + Profiler::DEBUG_SECONDS, $saved, 2);
        self::assertSame(['until' => $saved, 'locked' => false, 'timed' => false], $response->data);

        $request->set_param('enabled', false);
        self::assertSame(['until' => null, 'locked' => false, 'timed' => false], (new LogsController())->updateDebug($request)->data);
        self::assertSame(0, $saved);
    }
}
