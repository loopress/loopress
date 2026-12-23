<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared;

use Loopress\Shared\Profiler;
use Loopress\Tests\Stubs\FixtureException;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

final class ProfilerTest extends BrainMonkeyTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        // Static, request-scoped state: each test is a new request.
        foreach (['stats' => [], 'open' => [], 'httpCalls' => 0, 'httpTime' => 0.0, 'httpStart' => null, 'httpHosts' => [], 'queriesOffset' => 0] as $property => $value) {
            (new \ReflectionProperty(Profiler::class, $property))->setValue(null, $value);
        }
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

        // Its own only: the filter's three are the filter's.
        self::assertSame(2, $route['queries']);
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

    public function testCodeThatNeverReturnsIsRecordedAsInterruptedAtShutdown(): void
    {
        // As after an exit: `shutdown` fires while both are open.
        Profiler::measure('route Export::get', static function (): void {
            self::runQueries(1);
            Profiler::measure('filter export.php::rows', static function (): void {
                self::runQueries(2);
                Profiler::closeInterrupted();
            });
        });

        self::assertSame(1, Profiler::stats()['route Export::get']['calls']);
        self::assertSame(1, Profiler::stats()['route Export::get']['queries']);
        self::assertSame(1, Profiler::stats()['route Export::get']['interrupted']);
        self::assertSame(1, Profiler::stats()['filter export.php::rows']['interrupted']);
    }

    public function testTheServerTimingHeaderKeepsOnlyTheCostliestLabels(): void
    {
        for ($i = 0; $i < 50; $i++) {
            Profiler::measure("filter many.php::f{$i}", static fn(): null => null);
        }
        Profiler::measure('route Costly::get', static function (): void {
            usleep(30_000);
        });

        $header = Profiler::serverTiming();
        self::assertStringContainsString('route-Costly-get;dur=', $header);
        self::assertLessThanOrEqual(13, substr_count($header, ';dur=')); // 10 labels, wp, db, http
    }

    // Its own process: boot() runs once per request.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testACallMadeByAnotherHttpDebugHandlerKeepsTheFirstCallsTime(): void
    {
        Profiler::boot();

        // Before any handler that could start a call of its own.
        self::assertSame(PHP_INT_MIN, has_action('http_api_debug', [Profiler::class, 'endHttpCall']));
    }
}
