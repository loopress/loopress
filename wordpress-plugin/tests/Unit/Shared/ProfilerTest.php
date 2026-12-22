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
        // Static, request-scoped state: each test is a new request.
        foreach (['stats' => [], 'open' => [], 'route' => null, 'routeMatched' => false, 'httpCalls' => 0, 'httpTime' => 0.0, 'httpStart' => null, 'httpHosts' => [], 'sqlShapes' => [], 'debugging' => false, 'queriesOffset' => 0] as $property => $value) {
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

    public function testTheLogLineCarriesStatusMemoryAndOutgoingHttpCalls(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);

        Functions\when('wp_parse_url')->alias('parse_url');
        self::assertFalse(Profiler::startHttpCall(false));
        Profiler::endHttpCall(null, 'response', null, [], 'https://API.example.com/v1?key=secret');
        Profiler::endHttpCall(); // a call whose start another filter skipped still counts

        Profiler::measure('route Catalog::get', static fn(): null => null);
        $record = Profiler::record(12.0, ['slow', 'sample'], 0.1);

        self::assertSame(['slow', 'sample'], $record['reasons']);
        self::assertSame('page', $record['kind']);
        self::assertSame(0.1, $record['sampleRate'] ?? null);
        self::assertSame(2, $record['http']['calls']);
        self::assertSame(['api.example.com', '?'], array_column($record['http']['hosts'], 'host'));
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

    public function testCodeThatNeverReturnsIsRecordedAsInterruptedAtShutdown(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);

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
        $code = array_column(Profiler::record(12.0, ['slow'], 0.1)['code'], null, 'label');
        self::assertTrue($code['route Export::get']['interrupted'] ?? false);
        self::assertTrue($code['filter export.php::rows']['interrupted'] ?? false);
    }

    /** @return iterable<string, array{string, string}> */
    public static function queries(): iterable
    {
        yield 'numbers, never those in a name' => ['SELECT * FROM wp_2_posts WHERE ID = 12 LIMIT 0, 10', 'SELECT * FROM wp_2_posts WHERE ID = ? LIMIT ?, ?'];
        yield 'strings, escaped quotes included' => ["SELECT 1 FROM t WHERE a = 'it\\'s me' AND b = 'o''k' AND c = \"x\"", 'SELECT ? FROM t WHERE a = ? AND b = ? AND c = ?'];
        yield 'a list, whatever its length' => ["SELECT a FROM t\n  WHERE id IN (1, 2,3)", 'SELECT a FROM t WHERE id IN (?)'];
        yield 'many rows' => ["INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y')", 'INSERT INTO t (a, b) VALUES (?)'];
        yield 'a quote in a comment' => ["/* don't */ SELECT a FROM t WHERE mail = 'me@example.com'", '? SELECT a FROM t WHERE mail = ?'];
        yield 'a quote in a name' => ["SELECT `it's` FROM t WHERE mail = 'me@example.com'", "SELECT `it's` FROM t WHERE mail = ?"];
        yield 'a string cut by the length cap' => ["UPDATE t SET a = '" . str_repeat('secret ', 2000) . "'", 'UPDATE t SET a = ?'];
        yield 'an escape cut by the length cap' => ["UPDATE t SET a = '" . str_repeat('s', 3981) . "\\'tail'", 'UPDATE t SET a = ?'];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('queries')]
    public function testAQueryShapeKeepsNoValue(string $query, string $shape): void
    {
        self::assertSame($shape, Profiler::sqlShape($query));
    }

    public function testRepeatedQueriesAreListedMostRepeatedFirst(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);

        Profiler::countQuery('SELECT option_value FROM o');
        foreach ([1, 2] as $id) {
            Profiler::countQuery("SELECT * FROM terms WHERE id = {$id}");
        }
        foreach ([1, 2, 3] as $id) {
            self::assertSame("SELECT * FROM meta WHERE id = {$id}", Profiler::countQuery("SELECT * FROM meta WHERE id = {$id}"));
        }

        self::assertSame([
            ['query' => 'SELECT * FROM meta WHERE id = ?', 'count' => 3],
            ['query' => 'SELECT * FROM terms WHERE id = ?', 'count' => 2],
        ], Profiler::record(12.0, ['slow'], 0.1)['sql']);
    }

    // Its own process: a constant can't be undefined for the next test.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testDebugModeTimesTheQueriesRunAfterItStarted(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);
        Functions\when('get_option')->justReturn(time() + 60);
        define('LOOPRESS_PROFILE', 200);
        $wpdb = new class() {
            public int $num_queries = 7; // run before the plugin loaded, not in $queries
            /** @var list<array{string, float, string}> */
            public array $queries = [];
        };
        $GLOBALS['wpdb'] = $wpdb;

        Profiler::boot();
        self::assertTrue(defined('SAVEQUERIES'));
        self::assertFalse(Profiler::debugLocked());

        Profiler::measure('route Catalog::get', static function () use ($wpdb): void {
            $wpdb->queries[] = ['SELECT * FROM meta WHERE id = 1', 0.010, "require('index.php'), Loopress\\Shared\\Profiler::measure, Catalog->get, get_post_meta"];
            $wpdb->queries[] = ['SELECT * FROM meta WHERE id = 2', 0.020, 'other'];
            $wpdb->num_queries += 2;
        });
        $wpdb->queries[] = ['SELECT 1', 0.001, 'later'];
        ++$wpdb->num_queries;

        self::assertEqualsWithDelta(0.030, Profiler::stats()['route Catalog::get']['db'], 0.0001);
        $record = Profiler::record(50.0, ['slow'], 0.1);
        self::assertSame(31.0, $record['dbMs'] ?? null);
        self::assertSame(['query' => 'SELECT * FROM meta WHERE id = ?', 'count' => 2, 'ms' => 30.0, 'caller' => "require('index.php') > Catalog->get > get_post_meta"], $record['sql'][0]);
    }

    public function testDebugModeEndsByItself(): void
    {
        Functions\when('get_option')->justReturn((string) (time() + 60));
        self::assertNotNull(Profiler::debugUntil());

        Functions\when('get_option')->justReturn((string) (time() - 1));
        self::assertNull(Profiler::debugUntil());
    }

    public function testARestRequestIsLoggedUnderItsRegisteredRoute(): void
    {
        Functions\when('current_user_can')->justReturn(false);
        $route = '/shop/v1/items/(?P<id>[^/]+)';

        self::assertNull(Profiler::startRoute(null, null, new \WP_REST_Request('GET', '/shop/v1/items/12')));
        self::assertNull(Profiler::matchRoute(null, null, $route));
        // A request the route dispatches itself doesn't replace it.
        Profiler::startRoute(null, null, new \WP_REST_Request('GET', '/wp/v2/posts'));
        Profiler::matchRoute(null, null, '/wp/v2/posts');
        self::assertSame($route, self::route());

        // Permission refused: only the response knows the route.
        $refused = new \WP_REST_Response(null, 401);
        $refused->set_matched_route('/shop/v1/private');
        self::assertSame($refused, Profiler::addServerTiming($refused));
        self::assertSame('/shop/v1/private', self::route());
    }

    private static function route(): mixed
    {
        return (new \ReflectionProperty(Profiler::class, 'route'))->getValue();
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

    // Real processes: the race is between a size read and a rename, one process can't show it.
    public function testEveryFileStartsWithTheGuardWhenConcurrentRequestsRotateIt(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-profile-' . bin2hex(random_bytes(4));
        mkdir($dir);
        $path = $dir . '/profile.php';
        $code = 'require $argv[1]; for ($i = 0; $i < 800; $i++) { Loopress\Shared\Profiler::append($argv[2], str_repeat("j", 8000)); }';

        $processes = [];
        for ($i = 0; $i < 12; $i++) {
            $pipes = [];
            $processes[] = proc_open([PHP_BINARY, '-r', $code, '--', dirname(__DIR__, 3) . '/src/Shared/Profiler.php', $path], [], $pipes);
        }
        foreach ($processes as $process) {
            self::assertIsResource($process);
            self::assertSame(0, proc_close($process));
        }

        self::assertFileExists($dir . '/profile.1.php');
        foreach ([$path, $dir . '/profile.1.php'] as $file) {
            self::assertSame(Profiler::LOG_GUARD, file_get_contents($file, false, null, 0, strlen(Profiler::LOG_GUARD)));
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
