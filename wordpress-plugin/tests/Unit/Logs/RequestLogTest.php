<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Logs;

use Brain\Monkey\Functions;
use Loopress\Logs\ErrorThrottle;
use Loopress\Logs\ProfileLog;
use Loopress\Logs\RequestLog;
use Loopress\Logs\SqlQueries;
use Loopress\Shared\Profiler;
use Loopress\Shared\SiteErrors;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

final class RequestLogTest extends BrainMonkeyTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        // Static, request-scoped state: each test is a new request.
        foreach ([
            Profiler::class   => ['stats' => [], 'open' => [], 'httpCalls' => 0, 'httpTime' => 0.0, 'httpStart' => null, 'httpHosts' => [], 'queriesOffset' => 0, 'interruptedLabel' => null],
            SiteErrors::class => ['caught' => [], 'notLoaded' => [], 'seen' => null, 'origins' => []],
            SqlQueries::class => ['shapes' => [], 'debugging' => false],
            RequestLog::class => ['route' => null, 'registered' => false, 'request' => null, 'logged' => false],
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

    /** @return iterable<string, array{mixed, float|null}> */
    public static function thresholds(): iterable
    {
        yield 'a number of ms' => [200, 200.0];
        yield 'zero logs every request' => [0, 0.0];
        yield 'a float' => [12.5, 12.5];
        yield 'a numeric string' => ['150', 150.0];
        yield 'false turns it off' => [false, null];
        yield 'true names no threshold' => [true, null];
        yield 'null' => [null, null];
        yield 'a negative number' => [-1, null];
        yield 'a word' => ['yes', null];
        yield 'an empty string' => ['', null];
        yield 'infinity' => [INF, null];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('thresholds')]
    public function testOnlyANumberOfZeroOrMoreTurnsProfilingOn(mixed $value, ?float $expected): void
    {
        self::assertSame($expected, RequestLog::threshold($value));
    }

    // Its own process: a constant can't be undefined for the next test.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testLoopressProfileFalseLogsNothing(): void
    {
        define('LOOPRESS_PROFILE', false);
        RequestLog::boot();

        self::assertFalse(has_action('shutdown', [RequestLog::class, 'logRequest']));
        self::assertNull(RequestLog::thresholdMs());
    }

    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testWpCliCommandsAreNotLogged(): void
    {
        define('LOOPRESS_PROFILE', 0);
        define('WP_CLI', true);
        RequestLog::boot();

        self::assertFalse(has_action('shutdown', [RequestLog::class, 'logRequest']));
    }

    // The guard only stops the file once PHP has parsed all of it: a `<?php` a visitor puts in a
    // route (`?rest_route=/%3C%3Fphp`) would turn the log into a parse error, a 500 printing the server path with display_errors.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testOneGuardedLinePerRequestWithNoOpeningPhpTag(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-content-' . bin2hex(random_bytes(4));
        define('WP_CONTENT_DIR', $dir);
        define('LOOPRESS_PROFILE', 0);
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);
        Functions\when('get_option')->justReturn(0);
        Functions\when('wp_json_encode')->alias(static fn(mixed $data, int $flags = 0): string|false => json_encode($data, $flags));
        define('REST_REQUEST', true);
        RequestLog::startRoute(null, null, new \WP_REST_Request('GET', '/<?php ( <?= "x" ?>'));

        RequestLog::logRequest();
        // A site that fires `shutdown` itself: still one line.
        RequestLog::logRequest();

        $log = (string) file_get_contents(ProfileLog::logPath());
        self::assertSame(1, substr_count($log, "\n", strlen(ProfileLog::LOG_GUARD)));
        $line = substr($log, strlen(ProfileLog::LOG_GUARD));
        self::assertStringNotContainsString('<?', $line);
        $record = json_decode($line, true);
        self::assertIsArray($record);
        self::assertSame('/<?php ( <?= "x" ?>', $record['route'] ?? null);
        unlink(ProfileLog::logPath());
        rmdir(dirname(ProfileLog::logPath()));
        rmdir(dirname(ProfileLog::logPath(), 2));
        rmdir($dir);
    }

    // The request that saves Off booted with profiling on: it must not write its own line.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testNothingIsWrittenOnceTheThresholdIsOff(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-content-' . bin2hex(random_bytes(4));
        define('WP_CONTENT_DIR', $dir);
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);
        // A sample rate of 1: only the threshold can stop the line.
        Functions\when('get_option')->alias(static fn(string $name): mixed => $name === RequestLog::THRESHOLD_OPTION ? RequestLog::OFF : 1);
        Functions\when('wp_json_encode')->alias(static fn(mixed $data, int $flags = 0): string|false => json_encode($data, $flags));

        RequestLog::logRequest();

        self::assertDirectoryDoesNotExist($dir);
    }

    // A hook that throws: Loopress catches it and the page still answers 200.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testARequestWithACaughtErrorIsLoggedOnceAMinutePerFile(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-content-' . bin2hex(random_bytes(4));
        define('WP_CONTENT_DIR', $dir);
        define('LOOPRESS_PROFILE', 60_000_000);
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);
        Functions\when('get_option')->justReturn(0);
        Functions\when('wp_json_encode')->alias(static fn(mixed $data, int $flags = 0): string|false => json_encode($data, $flags));

        // Nothing to say: no line. A file that does not load fails on every request: no line either.
        SiteErrors::notLoaded(new \ParseError('x'), 'api/broken.php');
        RequestLog::logRequest();
        self::assertFileDoesNotExist(ProfileLog::logPath());

        for ($i = 0; $i < 3; $i++) {
            (new \ReflectionProperty(RequestLog::class, 'logged'))->setValue(null, false);
            try {
                Profiler::measure('action cart.php::count', static fn(): never => throw new \TypeError('jane@example.com in ' . __FILE__));
            } catch (\TypeError $e) {
                self::assertStringContainsString('jane', $e->getMessage()); // caught, as HookLoader does
            }
            RequestLog::logRequest();
        }

        $line = substr((string) file_get_contents(ProfileLog::logPath()), strlen(ProfileLog::LOG_GUARD));
        self::assertSame(1, substr_count($line, "\n"));
        self::assertStringNotContainsString('jane', $line);
        self::assertStringNotContainsString(__DIR__, $line);
        $record = json_decode($line, true);
        self::assertIsArray($record);
        self::assertSame(['exception'], $record['reasons']);
        self::assertIsArray($record['errors']);
        self::assertSame(['TypeError', 'ParseError'], array_column($record['errors'], 'type'));

        // Another file has its own minute, and this one gets a line again after it.
        self::assertTrue(ErrorThrottle::allows(['hooks/other.php'], time()));
        self::assertFalse(ErrorThrottle::allows(['hooks/other.php'], time()));
        self::assertTrue(ErrorThrottle::allows(['hooks/other.php'], time() + 61));
        exec('rm -rf ' . escapeshellarg($dir));
    }

    // The request holding the lock writes a time later than the moment the waiting one arrived.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testARequestThatWaitedForTheThrottleSeesTheLineWrittenMeanwhile(): void
    {
        $dir = sys_get_temp_dir() . '/loopress-content-' . bin2hex(random_bytes(4));
        define('WP_CONTENT_DIR', $dir);
        Functions\when('wp_json_encode')->alias(static fn(mixed $data, int $flags = 0): string|false => json_encode($data, $flags));
        mkdir(dirname(ErrorThrottle::path()), 0o777, true);

        $script = '$h = fopen($argv[1], "c+"); flock($h, LOCK_EX); echo "locked\n"; sleep(2);'
            . ' fwrite($h, $argv[2] . json_encode(["hooks/a.php" => time()]));';
        $other  = proc_open([PHP_BINARY, '-r', $script, ErrorThrottle::path(), ProfileLog::LOG_GUARD], [1 => ['pipe', 'w']], $pipes);
        self::assertIsResource($other);
        self::assertSame("locked\n", fgets($pipes[1]));

        self::assertFalse(ErrorThrottle::allows(['hooks/a.php']));
        proc_close($other);
        exec('rm -rf ' . escapeshellarg($dir));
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
        $record = RequestLog::record(12.0, ['slow', 'sample'], 0.1);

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

    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testNoDatabaseTimeWhenAPluginEmptiedTheTimedQueries(): void
    {
        define('SAVEQUERIES', true);
        define('WP_CONTENT_DIR', '/site/wp-content');
        define('ABSPATH', '/site/');
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);
        $wpdb = new class() {
            public int $num_queries = 2;

            /** @var list<array{string, float, string, float, array<string, mixed>}> */
            public array $queries = [['SELECT 1', 0.002, 'main', 0.0, []], ['SELECT 2', 0.003, 'main', 0.0, []]];
        };
        $GLOBALS['wpdb'] = $wpdb;
        self::assertSame(5.0, RequestLog::record(12.0, ['slow'], 0.1)['dbMs'] ?? null);

        $wpdb->queries = [];
        self::assertArrayNotHasKey('dbMs', RequestLog::record(12.0, ['slow'], 0.1));
    }

    public function testALineSaysWhetherItIsSlowSampledOrBoth(): void
    {
        self::assertSame(['slow'], RequestLog::reasons(300.0, 200.0, 0.0, 0.5));
        self::assertSame([], RequestLog::reasons(10.0, 200.0, 0.01, 0.5));
        self::assertSame(['sample'], RequestLog::reasons(10.0, 200.0, 0.01, 0.005));
        // A slow request drawn for the sample keeps both marks, or the sample would lose its slow end.
        self::assertSame(['slow', 'sample'], RequestLog::reasons(300.0, 200.0, 0.01, 0.005));
    }

    public function testARestRequestIsLoggedUnderItsRegisteredRoute(): void
    {
        $route   = '/shop/v1/items/(?P<id>[^/]+)';
        $request = new \WP_REST_Request('GET', '/shop/v1/items/12');
        $inner   = new \WP_REST_Request('GET', '/wp/v2/posts');

        self::assertNull(RequestLog::startRoute(null, null, $request));
        // A request its permission check dispatches comes first, and doesn't take its place.
        RequestLog::startRoute(null, null, $inner);
        RequestLog::matchRoute(null, $inner, '/wp/v2/posts');
        self::assertSame('/shop/v1/items/12', self::route());

        self::assertNull(RequestLog::matchRoute(null, $request, $route));
        // Nor does one its own code dispatches.
        RequestLog::matchRoute(null, $inner, '/wp/v2/posts');
        self::assertSame($route, self::route());

        // Nor a resource WordPress embeds in the response.
        $embedded = new \WP_REST_Response(null);
        $embedded->set_matched_route('/wp/v2/users/(?P<id>[\d]+)');
        RequestLog::answerRoute($embedded, null, new \WP_REST_Request('GET', '/wp/v2/users/1'));
        self::assertSame($route, self::route());
    }

    public function testARefusedRequestIsLoggedUnderTheRouteOfItsResponse(): void
    {
        $request = new \WP_REST_Request('GET', '/shop/v1/private/12');
        RequestLog::startRoute(null, null, $request);
        $refused = new \WP_REST_Response(null, 401);
        $refused->set_matched_route('/shop/v1/private/(?P<id>[^/]+)');

        self::assertSame($refused, RequestLog::answerRoute($refused, null, $request));
        self::assertSame('/shop/v1/private/(?P<id>[^/]+)', self::route());
    }

    // Its own process: REST_REQUEST can't be undefined for the next test.
    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testALineSaysItsRouteOrActionExistsOnlyWhenItDoes(): void
    {
        Functions\when('wp_doing_cron')->justReturn(false);
        Functions\when('wp_doing_ajax')->justReturn(false);
        Functions\when('sanitize_key')->alias(static fn(string $key): string => strtolower((string) preg_replace('/[^a-z0-9_\-]/i', '', $key)));
        Functions\when('has_action')->alias(static fn(string $hook): bool => $hook === 'wp_ajax_nopriv_loadMore');

        // Ajax: the hook admin-ajax.php runs is named with the action as received, not as logged.
        Functions\when('wp_doing_ajax')->justReturn(true);
        foreach (['loadMore' => true, 'a@b.com' => null] as $action => $registered) {
            $_REQUEST['action'] = $action;
            $record = RequestLog::record(1.0, ['slow'], 1.0);
            self::assertSame($registered, $record['registered'] ?? null);
            // The registered action keeps its own name, a visitor's text is sanitized.
            self::assertSame($registered === true ? 'loadMore' : 'abcom', $record['action'] ?? null);
        }
        unset($_REQUEST['action']);
        Functions\when('wp_doing_ajax')->justReturn(false);

        define('REST_REQUEST', true);
        $request = new \WP_REST_Request('GET', '/shop/v1/a@b.com');
        RequestLog::startRoute(null, null, $request);
        self::assertArrayNotHasKey('registered', RequestLog::record(1.0, ['slow'], 1.0));

        RequestLog::matchRoute(null, $request, '/shop/v1/(?P<id>[^/]+)');
        self::assertTrue(RequestLog::record(1.0, ['slow'], 1.0)['registered'] ?? null);
    }

    private static function route(): mixed
    {
        return (new \ReflectionProperty(RequestLog::class, 'route'))->getValue();
    }

    public function testProfilingIsOnAt500MsWithNoConstantAndNoOption(): void
    {
        self::withOptions([]);

        self::assertSame(500.0, RequestLog::thresholdMs());
        self::assertFalse(RequestLog::thresholdLocked());
    }

    /** @return iterable<string, array{mixed, float|null}> */
    public static function storedThresholds(): iterable
    {
        yield 'off' => ['off', null];
        yield 'a number, as the database returns it' => ['2000', 2000.0];
        yield 'an invalid value' => ['fast', null];
        yield 'an empty value' => ['', null];
        yield 'an array' => [[500], null];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('storedThresholds')]
    public function testTheOptionSetsTheThreshold(mixed $stored, ?float $expected): void
    {
        self::withOptions([RequestLog::THRESHOLD_OPTION => $stored]);

        self::assertSame($expected, RequestLog::thresholdMs());
    }

    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testANumberInTheConstantWinsOverOff(): void
    {
        define('LOOPRESS_PROFILE', 200);
        self::withOptions([RequestLog::THRESHOLD_OPTION => RequestLog::OFF]);

        self::assertSame(200.0, RequestLog::thresholdMs());
    }

    #[\PHPUnit\Framework\Attributes\RunInSeparateProcess]
    #[\PHPUnit\Framework\Attributes\PreserveGlobalState(false)]
    public function testFalseInTheConstantWinsOverANumber(): void
    {
        define('LOOPRESS_PROFILE', false);
        self::withOptions([RequestLog::THRESHOLD_OPTION => 500]);

        self::assertNull(RequestLog::thresholdMs());
        self::assertTrue(RequestLog::thresholdLocked());
    }

    /** @return iterable<string, array{float, int, float}> */
    public static function rotations(): iterable
    {
        yield 'a busy site: full in 4 minutes' => [1.0, 240, 0.01];
        yield 'full in 6 hours' => [1.0, 21_600, 0.25];
        yield 'a quiet site: full in 10 days' => [1.0, 864_000, 1.0];
        yield 'traffic that drops: full in 5 days at 10%' => [0.1, 432_000, 0.5];
        yield 'still busy at the lowest rate' => [0.01, 3_600, 0.01];
        yield 'a clock set back' => [0.5, 0, 0.01];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('rotations')]
    public function testARotationSetsTheRateThatFillsTheLogInADay(float $rate, int $seconds, float $expected): void
    {
        $saved = [];
        self::withOptions([RequestLog::AUTOMATIC_RATE_OPTION => $rate]);
        Functions\when('update_option')->alias(static function (string $name, mixed $value) use (&$saved): bool {
            $saved[$name] = $value;
            return true;
        });

        RequestLog::adjustAutomaticRate($seconds);

        self::assertSame([RequestLog::AUTOMATIC_RATE_OPTION => $expected], $saved);
    }

    public function testARotationLeavesAFixedRateAlone(): void
    {
        self::withOptions([RequestLog::SAMPLE_OPTION => 0.1]);
        Functions\expect('update_option')->never();

        RequestLog::adjustAutomaticRate(60);

        self::assertSame(0.1, RequestLog::sampleRate());
    }

    /** @param array<string, mixed> $options */
    private static function withOptions(array $options): void
    {
        Functions\when('get_option')->alias(static fn(string $name, mixed $fallback = false): mixed => $options[$name] ?? $fallback);
    }

    public function testTheSampleRateIsAutomaticByDefaultAndStaysBetweenZeroAndOne(): void
    {
        self::withOptions([]);
        self::assertSame('auto', RequestLog::sampleSetting());
        self::assertSame(1.0, RequestLog::sampleRate());

        self::withOptions([RequestLog::AUTOMATIC_RATE_OPTION => '0.25']);
        self::assertSame(0.25, RequestLog::sampleRate());

        Functions\when('get_option')->justReturn('3');
        self::assertSame(1.0, RequestLog::sampleRate());

        Functions\when('get_option')->justReturn('nonsense');
        self::assertSame(1.0, RequestLog::sampleRate());
    }
}
