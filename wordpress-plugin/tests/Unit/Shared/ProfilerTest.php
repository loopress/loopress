<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared;

use Loopress\Shared\Profiler;
use Loopress\Tests\Stubs\FixtureException;
use Brain\Monkey\Functions;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

final class ProfilerTest extends BrainMonkeyTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $GLOBALS['wpdb'] = new class() {
            public int $num_queries = 0;
        };
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['wpdb']);
        parent::tearDown();
    }

    public function testNestedLabelTimeIsLeftOutOfTheParentsSelfTime(): void
    {
        Profiler::measure('route Catalog::get', static function (): void {
            self::runQueries(2);
            Profiler::measure('filter title.php::clean', static function (): void {
                self::runQueries(3);
                usleep(20_000);
            });
        });

        $stats  = Profiler::stats();
        $route  = $stats['route Catalog::get'];
        $filter = $stats['filter title.php::clean'];

        self::assertSame(5, $route['queries']);
        self::assertSame(3, $filter['queries']);
        self::assertGreaterThanOrEqual(0.02, $filter['self']);
        self::assertLessThan(0.02, $route['self']);
        self::assertGreaterThanOrEqual($filter['total'], $route['total']);
    }

    private static function runQueries(int $count): void
    {
        /** @var \wpdb $wpdb */
        global $wpdb;
        $wpdb->num_queries += $count;
    }

    public function testRepeatedCallsAddUpAndAThrowIsStillRecorded(): void
    {
        Profiler::measure('action cart.php::count', static fn(): null => null);

        try {
            Profiler::measure('action cart.php::count', static function (): never {
                throw new FixtureException('boom');
            });
        } catch (FixtureException $e) {
            self::assertSame('boom', $e->getMessage());
        }

        self::assertSame(2, Profiler::stats()['action cart.php::count']['calls']);
        self::assertStringContainsString('action-cart-php-count;dur=', Profiler::serverTiming());
    }

    public function testTheLogLineCarriesStatusMemoryAndOutgoingHttpCalls(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);

        self::assertSame('pre', Profiler::startHttpCall('pre'));
        Profiler::endHttpCall();
        Profiler::endHttpCall(); // a call whose start another filter skipped still counts

        Profiler::measure('route Catalog::get', static fn(): null => null);
        $record = Profiler::record(12.0, ['slow', 'sample'], 0.1);

        self::assertSame(['slow', 'sample'], $record['reasons']);
        self::assertSame('page', $record['kind']);
        self::assertSame(0.1, $record['sampleRate'] ?? null);
        self::assertSame(2, $record['http']['calls']);
        self::assertGreaterThan(0.0, $record['memoryMb']);
        self::assertArrayNotHasKey('action', $record);
        // Encoded the way logRequest() writes it: one JSON object, on one line.
        $line = (string) json_encode($record);
        self::assertStringNotContainsString("\n", $line);
        self::assertStringContainsString('"reasons":["slow","sample"]', $line);
    }

    public function testALineSaysWhetherItIsSlowSampledOrBoth(): void
    {
        self::assertSame(['slow'], Profiler::reasons(300.0, 200.0, 0.0, 0.5));
        self::assertSame([], Profiler::reasons(10.0, 200.0, 0.01, 0.5));
        self::assertSame(['sample'], Profiler::reasons(10.0, 200.0, 0.01, 0.005));
        // A slow request drawn for the sample keeps both marks, or the sample would lose its slow end.
        self::assertSame(['slow', 'sample'], Profiler::reasons(300.0, 200.0, 0.01, 0.005));
    }

    public function testTheLogFileIsGuardedAndRotatesAtItsCap(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path = $dir . '/profile.php';

        Profiler::append($path, 'first');
        Profiler::append($path, 'second');
        self::assertSame(Profiler::LOG_GUARD . "first\nsecond\n", file_get_contents($path));

        file_put_contents($path, str_repeat('x', Profiler::MAX_LOG_BYTES));
        Profiler::append($path, 'after rotation');

        self::assertSame(Profiler::LOG_GUARD . "after rotation\n", file_get_contents($path));
        self::assertSame(Profiler::MAX_LOG_BYTES, filesize($dir . '/profile.1.php'));

        unlink($path);
        unlink($dir . '/profile.1.php');
        unlink($dir . '/profile.lock');
        rmdir($dir);
    }

    public function testTheSampleRateDefaultsToOneInTenAndStaysBetweenZeroAndOne(): void
    {
        Functions\when('get_option')->alias(static fn(string $name, mixed $fallback): mixed => $fallback);
        self::assertSame(0.1, Profiler::sampleRate());

        Functions\when('get_option')->justReturn('3');
        self::assertSame(1.0, Profiler::sampleRate());

        Functions\when('get_option')->justReturn('nonsense');
        self::assertSame(0.1, Profiler::sampleRate());
    }
}
