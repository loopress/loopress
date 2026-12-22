<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared;

use Loopress\Shared\Profiler;
use Loopress\Tests\Stubs\FixtureException;
use PHPUnit\Framework\TestCase;

final class ProfilerTest extends TestCase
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
}
