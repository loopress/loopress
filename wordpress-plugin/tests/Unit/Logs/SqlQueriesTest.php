<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Brain\Monkey\Functions;
use Loopress\Logs\RequestLog;
use Loopress\Logs\SqlQueries;
use Loopress\Shared\Profiler;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

final class SqlQueriesTest extends BrainMonkeyTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        // Static, request-scoped state: each test is a new request.
        foreach ([
            Profiler::class   => ['stats' => [], 'open' => [], 'httpCalls' => 0, 'httpTime' => 0.0, 'httpStart' => null, 'httpHosts' => [], 'queriesOffset' => 0],
            SqlQueries::class => ['shapes' => [], 'debugging' => false],
            RequestLog::class => ['route' => null, 'request' => null, 'logged' => false],
        ] as $class => $properties) {
            foreach ($properties as $property => $value) {
                (new \ReflectionProperty($class, $property))->setValue(null, $value);
            }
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

    /** @return iterable<string, array{string, string}> */
    public static function queries(): iterable
    {
        yield 'numbers, never those in a name' => ['SELECT * FROM wp_2_posts WHERE ID = 12 LIMIT 0, 10', 'SELECT * FROM wp_2_posts WHERE ID = ? LIMIT ?, ?'];
        yield 'strings, doubled quotes included' => ["SELECT 1 FROM t WHERE b = 'o''k' AND c = \"x\" AND d = 'a\\\\'", 'SELECT ? FROM t WHERE b = ? AND c = ? AND d = ?'];
        // Either one string or two, depending on MySQL's NO_BACKSLASH_ESCAPES: cut there.
        yield 'a backslash before a quote' => ["SELECT a FROM t WHERE folder = 'C:\\' AND token = 'secret'", 'SELECT a FROM t WHERE folder = ?'];
        yield 'a backslash before a double quote' => ['SELECT a FROM t WHERE folder = "C:\\" AND token = "secret"', 'SELECT a FROM t WHERE folder = ?'];
        yield 'a list, whatever its length' => ["SELECT a FROM t\n  WHERE id IN (1, 2,3)", 'SELECT a FROM t WHERE id IN (?)'];
        yield 'hexadecimal and binary numbers' => ['SELECT a FROM t WHERE b = 0x4142 AND c = 0b01000001', 'SELECT a FROM t WHERE b = ? AND c = ?'];
        yield 'many rows' => ["INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y')", 'INSERT INTO t (a, b) VALUES (?)'];
        yield 'a quote in a comment' => ["/* don't */ SELECT a FROM t WHERE mail = 'me@example.com'", '? SELECT a FROM t WHERE mail = ?'];
        yield 'a quote in a name' => ["SELECT `it's` FROM t WHERE mail = 'me@example.com'", "SELECT `it's` FROM t WHERE mail = ?"];
        yield 'a string cut by the length cap' => ["UPDATE t SET a = '" . str_repeat('secret ', 2000) . "'", 'UPDATE t SET a = ?'];
        yield 'an escape cut by the length cap' => ["UPDATE t SET a = '" . str_repeat('s', 3981) . "\\'tail'", 'UPDATE t SET a = ?'];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('queries')]
    public function testAQueryShapeKeepsNoValue(string $query, string $shape): void
    {
        self::assertSame($shape, SqlQueries::shape($query));
    }

    public function testRepeatedQueriesAreListedMostRepeatedFirst(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);

        SqlQueries::count('SELECT option_value FROM o');
        foreach ([1, 2] as $id) {
            SqlQueries::count("SELECT * FROM terms WHERE id = {$id}");
        }
        foreach ([1, 2, 3] as $id) {
            self::assertSame("SELECT * FROM meta WHERE id = {$id}", SqlQueries::count("SELECT * FROM meta WHERE id = {$id}"));
        }

        self::assertSame([
            ['query' => 'SELECT * FROM meta WHERE id = ?', 'count' => 3],
            ['query' => 'SELECT * FROM terms WHERE id = ?', 'count' => 2],
        ], RequestLog::record(12.0, ['slow'], 0.1)['sql']);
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
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', '/srv/site/wp-content');
        }
        if (!defined('ABSPATH')) {
            define('ABSPATH', '/srv/site/');
        }
        $wpdb = new class() {
            public int $num_queries = 7; // run before the plugin loaded, not in $queries
            /** @var list<array{string, float, string}> */
            public array $queries = [];
        };
        $GLOBALS['wpdb'] = $wpdb;

        RequestLog::boot();
        self::assertTrue(defined('SAVEQUERIES'));
        self::assertFalse(SqlQueries::debugLocked());

        Profiler::measure('route Catalog::get', static function () use ($wpdb): void {
            $wpdb->queries[] = ['SELECT * FROM meta WHERE id = 1', 0.010, "require('index.php'), Loopress\\Shared\\Profiler::measure, {closure:/srv/plugins/shop/boot/app.php:13}, Catalog->get, get_post_meta"];
            $wpdb->queries[] = ['SELECT * FROM meta WHERE id = 2', 0.020, 'other'];
            $wpdb->num_queries += 2;
        });
        $wpdb->queries[] = ['SELECT 1', 0.001, 'later'];
        ++$wpdb->num_queries;

        self::assertEqualsWithDelta(0.030, Profiler::stats()['route Catalog::get']['db'], 0.0001);
        $record = RequestLog::record(50.0, ['slow'], 0.1);
        self::assertSame(31.0, $record['dbMs'] ?? null);
        self::assertSame(['query' => 'SELECT * FROM meta WHERE id = ?', 'count' => 2, 'ms' => 30.0, 'caller' => "require('index.php') > {closure:shop/boot/app.php:13} > Catalog->get > get_post_meta"], $record['sql'][0]);
    }

    // WordPress declares `public $queries;`: null until a first query is saved. Loopress's own boot
    // runs none, and wp-admin, where debug mode is turned off, would be down too.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testDebugModeBeforeTheFirstSavedQueryBreaksNothing(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);
        Functions\when('get_option')->justReturn(time() + 60);
        define('LOOPRESS_PROFILE', 200);
        $wpdb = new class() {
            public int $num_queries = 3;
            /** @var list<array{string, float, string}>|null */
            public ?array $queries = null;
        };
        $GLOBALS['wpdb'] = $wpdb;

        RequestLog::boot();
        self::assertTrue(Profiler::savesQueries());

        Profiler::measure('loopress boot', static fn(): null => null);
        self::assertSame(0.0, Profiler::stats()['loopress boot']['db']);
        self::assertStringContainsString('db;dur=0.0', Profiler::serverTiming());
        $record = RequestLog::record(50.0, ['slow'], 0.1);
        self::assertSame(0.0, $record['dbMs'] ?? null);
        self::assertSame([], $record['sql']);
    }

    public function testDebugModeEndsByItself(): void
    {
        Functions\when('get_option')->justReturn((string) (time() + 60));
        self::assertNotNull(SqlQueries::debugUntil());

        Functions\when('get_option')->justReturn((string) (time() - 1));
        self::assertNull(SqlQueries::debugUntil());
    }
}
