<?php

declare(strict_types=1);

namespace Loopress\Shared;

/**
 * Times the site's own code (routes/, hooks/, blocks/) inside the wrappers Loopress already puts
 * around it, so a slow request tells WordPress, Loopress and the site's code apart.
 *
 * Per label (e.g. `route Catalog::get`): calls, total time, self time (minus the labels it
 * triggers itself, e.g. a site filter fired by get_the_title() inside a route), SQL queries, and
 * SQL time when SAVEQUERIES is on, both also without those labels'. Always collected (one microtime() and one int read per call),
 * only shown:
 * - as a Server-Timing header on REST responses, to users who can manage_options (DevTools >
 *   Network > Timing);
 * - as one line in wp-content/loopress/logs/ (profile.php for a slow or failed request,
 *   profile-sample.php for a sampled one, so the sample never pushes the slow ones out), when LOOPRESS_PROFILE is defined, for a
 *   request that is slow (over LOOPRESS_PROFILE ms), failed (status 500 or more), or drawn at
 *   random (the SAMPLE_OPTION share, one in ten by default, set in the Performance tab: a fair
 *   picture of all the traffic, not only its slow end). The line says which of the three. Covers cron, admin-ajax
 *   and pages, which no header can. It also carries the response status, the peak memory and the
 *   outgoing HTTP calls (count and time): a slow external API is a classic cause no SQL count shows.
 *
 * A file of its own rather than debug.log: WordPress never caps nor rotates debug.log, and a
 * sampled profile would grow it for good. These rotate at MAX_LOG_BYTES (one previous file
 * kept each), is readable whatever WP_DEBUG_LOG says, and starts with `<?php exit; ?>` so opening it in
 * a browser shows nothing. An append, never the database: profiling matters most when MySQL is
 * the bottleneck.
 * Nothing leaves the site, and no value of a SQL query is written, only its shape.
 *
 * ponytail: static, request-scoped state, the wrappers live in loaders built by the container and
 * this is the one thing they share. Move it into the container if a second consumer ever needs it.
 */
final class Profiler
{
    /** @var array<string, array{calls: int, total: float, self: float, queries: int, db: float, interrupted: int}> */
    private static array $stats = [];

    /**
     * The measure() calls still running, outermost first. child*: what the labels nested in it used.
     *
     * @var list<array{label: string, start: float, queriesStart: int, childTime: float, childQueries: int, childDb: float}>
     */
    private static array $open = [];

    // The REST route that answers this request, as registered (`/shop/v1/items/(?P<id>[^/]+)`).
    private static ?string $route = null;

    private static bool $routeMatched = false;

    private static bool $booted = false;

    private static int $httpCalls = 0;

    private static float $httpTime = 0.0;

    private static ?float $httpStart = null;

    /** @var array<string, array{calls: int, time: float}> outgoing calls by host */
    private static array $httpHosts = [];

    /** @var array<string, int> how many times each query shape ran */
    private static array $sqlShapes = [];

    // SAVEQUERIES turned on here, by debug mode, rather than by the site.
    private static bool $debugging = false;

    // Queries already run by then: $wpdb->queries starts after them.
    private static int $queriesOffset = 0;

    public const string SAMPLE_OPTION = 'loopress_profile_sample_rate';

    public const float DEFAULT_SAMPLE_RATE = 0.1;

    // When debug mode ends, a Unix timestamp. It ends by itself: SAVEQUERIES keeps every query and
    // its backtrace in memory, not something to forget on a live site.
    public const string DEBUG_OPTION = 'loopress_profile_debug_until';

    public const int DEBUG_SECONDS = 15 * 60;

    private const int MAX_SQL_SHAPES = 5;

    // ponytail: shapes past this many in one request are not counted, a long cron could build
    // thousands. Raise it if a real log misses an obvious repeat.
    private const int MAX_TRACKED_SHAPES = 500;

    // Per log: two files of this size at most, the current one and the previous.
    public const int MAX_LOG_BYTES = 5 * 1024 * 1024;

    // A header past the web server's buffer (4 KB on some nginx) turns the response into a 502.
    private const int MAX_TIMING_LABELS = 10;

    // Opened by a browser, the file runs this line and stops: the lines below are never served.
    public const string LOG_GUARD = "<?php exit; ?>\n";

    /**
     * @template T
     * @param callable(): T $callback
     * @return T
     */
    public static function measure(string $label, callable $callback): mixed
    {
        $depth        = count(self::$open);
        self::$open[] = [
            'label'        => $label,
            'start'        => microtime(true),
            'queriesStart' => self::queryCount(),
            'childTime'    => 0.0,
            'childQueries' => 0,
            'childDb'      => 0.0,
        ];

        try {
            return $callback();
        } finally {
            // Already closed when the callback itself fired `shutdown`.
            if (count(self::$open) > $depth) {
                self::close(false);
            }
        }
    }

    private static function close(bool $interrupted): void
    {
        $span = array_pop(self::$open);
        if ($span === null) {
            return;
        }

        $total   = microtime(true) - $span['start'];
        $queries = self::queryCount() - $span['queriesStart'];
        $db      = self::queryTime($span['queriesStart']);

        $parent = array_pop(self::$open);
        if ($parent !== null) {
            $parent['childTime']    += $total;
            $parent['childQueries'] += $queries;
            $parent['childDb']      += $db;
            self::$open[] = $parent;
        }

        $stat = self::$stats[$span['label']] ?? ['calls' => 0, 'total' => 0.0, 'self' => 0.0, 'queries' => 0, 'db' => 0.0, 'interrupted' => 0];
        ++$stat['calls'];
        $stat['total']       += $total;
        $stat['self']        += $total - $span['childTime'];
        $stat['queries']     += $queries - $span['childQueries'];
        $stat['db']          += $db - $span['childDb'];
        $stat['interrupted'] += $interrupted ? 1 : 0;
        self::$stats[$span['label']] = $stat;
    }

    /**
     * PHP skips `finally` on exit, a timeout or exhausted memory: a route that streams a file, or
     * the very code that ran out of time, would be missing from its own line. What is still open
     * when WordPress shuts down is that code.
     *
     * @psalm-api a WordPress action callback
     */
    public static function closeInterrupted(): void
    {
        while (self::$open !== []) {
            self::close(true);
        }
    }

    // Called once, before Plugin boots: Loopress's own boot is the first label.
    public static function boot(): void
    {
        if (self::$booted) {
            return;
        }
        self::$booted = true;

        add_filter(AutoloadedOptions::FILTER, static fn(array $options): array => $options + [
            self::SAMPLE_OPTION => self::DEFAULT_SAMPLE_RATE,
            self::DEBUG_OPTION  => 0,
        ]);
        if (defined('LOOPRESS_PROFILE')) {
            self::startDebugging();
            add_filter('query', [self::class, 'countQuery'], PHP_INT_MAX);
        }

        add_filter('rest_pre_dispatch', [self::class, 'startRoute'], PHP_INT_MAX, 3);
        add_filter('rest_dispatch_request', [self::class, 'matchRoute'], PHP_INT_MAX, 3);
        add_filter('rest_post_dispatch', [self::class, 'addServerTiming'], PHP_INT_MAX);
        add_action('shutdown', [self::class, 'closeInterrupted'], PHP_INT_MIN);
        add_action('shutdown', [self::class, 'logRequest'], PHP_INT_MAX);
        // Last filter before WordPress sends the request, and the action it fires once it has
        // the response: together, each call's duration.
        add_filter('pre_http_request', [self::class, 'startHttpCall'], PHP_INT_MAX);
        add_action('http_api_debug', [self::class, 'endHttpCall'], 10, 5);
    }

    /**
     * @param mixed $preempt
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function startHttpCall($preempt)
    {
        // Answered by another filter: no call goes out.
        self::$httpStart = $preempt === false ? microtime(true) : null;

        return $preempt;
    }

    /**
     * @param mixed $_response
     * @param mixed $_context
     * @param mixed $_class
     * @param mixed $_args
     * @param mixed $url
     *
     * @psalm-api a WordPress action callback
     */
    public static function endHttpCall($_response = null, $_context = null, $_class = null, $_args = null, $url = null): void
    {
        $time = self::$httpStart === null ? 0.0 : microtime(true) - self::$httpStart;
        self::$httpStart = null;
        ++self::$httpCalls;
        self::$httpTime += $time;

        // The host only: a path or a query string can carry a key.
        $host  = is_string($url) ? wp_parse_url($url, PHP_URL_HOST) : null;
        $host  = is_string($host) ? strtolower($host) : '?';
        $total = self::$httpHosts[$host] ?? ['calls' => 0, 'time' => 0.0];
        self::$httpHosts[$host] = ['calls' => $total['calls'] + 1, 'time' => $total['time'] + $time];
    }

    // wpdb checks SAVEQUERIES at each query, so it can be turned on now, for the queries to come.
    private static function startDebugging(): void
    {
        if (defined('SAVEQUERIES') || self::debugUntil() === null) {
            return;
        }

        define('SAVEQUERIES', true);
        self::$debugging     = true;
        self::$queriesOffset = self::queryCount();
    }

    // Null when debug mode is off or over.
    public static function debugUntil(): ?int
    {
        $until = get_option(self::DEBUG_OPTION, 0);
        $until = is_numeric($until) ? (int) $until : 0;

        return $until > time() ? $until : null;
    }

    // The site sets SAVEQUERIES itself, on or off: debug mode then changes nothing.
    public static function debugLocked(): bool
    {
        return defined('SAVEQUERIES') && !self::$debugging;
    }

    /**
     * @param mixed $query
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function countQuery($query)
    {
        if (is_string($query) && $query !== '') {
            $shape = self::sqlShape($query);
            if (isset(self::$sqlShapes[$shape]) || count(self::$sqlShapes) < self::MAX_TRACKED_SHAPES) {
                self::$sqlShapes[$shape] = (self::$sqlShapes[$shape] ?? 0) + 1;
            }
        }

        return $query;
    }

    /**
     * A query with each value replaced by `?`: the same query run for 44 posts is one shape, and
     * no email or token reaches the log. Values are found in one left-to-right pass, so a quote
     * inside a comment or a `name` can't shift where a string starts. A string cut short by the
     * length cap is a value up to the end.
     */
    public static function sqlShape(string $query): string
    {
        $shape = preg_replace(
            [
                '~`[^`]*+`(*SKIP)(*FAIL)|/\*.*?(?:\*/|$)|(?:--\s|\#)[^\n]*+|\'(?:[^\'\\\\]|\\\\.|\'\')*+(?:\'|\\\\?$)|"(?:[^"\\\\]|\\\\.|"")*+(?:"|\\\\?$)|\b0x[0-9a-f]+\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b~is',
                '~\s+~',
                // IN (1, 2, 3) and VALUES (1, 2), (3, 4): the number of values isn't the shape.
                '~\(\s?\?(?:\s?,\s?\?)+\s?\)~',
                '~\(\?\)(?:\s?,\s?\(\?\))+~',
            ],
            ['?', ' ', '(?)', '(?)'],
            substr($query, 0, 4000),
        );

        // Null when the pattern fails: say so rather than write the query as is.
        return $shape === null ? '(unreadable query)' : substr(trim($shape), 0, 300);
    }

    /**
     * The queries worth a look: those that ran more than once, most repeated first. With
     * SAVEQUERIES, the costliest instead, with their time and the code that ran them first.
     *
     * @return list<array{query: string, count: int, ms?: float, caller?: string}>
     */
    private static function sql(): array
    {
        /** @var \wpdb|null $wpdb */
        global $wpdb;
        if (!self::savesQueries() || $wpdb === null) {
            $repeated = array_filter(self::$sqlShapes, static fn(int $count): bool => $count > 1);
            arsort($repeated);

            $rows = [];
            foreach (array_slice($repeated, 0, self::MAX_SQL_SHAPES, true) as $shape => $count) {
                $rows[] = ['query' => (string) $shape, 'count' => $count];
            }

            return $rows;
        }

        $timed = [];
        foreach ($wpdb->queries as $query) {
            $shape = self::sqlShape($query[0]);
            $row   = $timed[$shape] ?? ['count' => 0, 'time' => 0.0, 'caller' => self::caller($query[2])];
            ++$row['count'];
            $row['time'] += $query[1];
            $timed[$shape] = $row;
        }
        uasort($timed, static fn(array $a, array $b): int => $b['time'] <=> $a['time']);

        $rows = [];
        foreach (array_slice($timed, 0, self::MAX_SQL_SHAPES, true) as $shape => $row) {
            $rows[] = ['query' => (string) $shape, 'count' => $row['count'], 'ms' => self::round($row['time'] * 1000.0), 'caller' => $row['caller']];
        }

        return $rows;
    }

    // The last calls of WordPress's backtrace, enough to recognise a plugin, without this class's own.
    private static function caller(string $backtrace): string
    {
        $calls = array_filter(explode(', ', $backtrace), static fn(string $call): bool => !str_contains($call, self::class));

        return implode(' > ', array_slice($calls, -5));
    }

    /** @return list<array{host: string, calls: int, ms: float}> */
    private static function httpHosts(): array
    {
        $hosts = self::$httpHosts;
        uasort($hosts, static fn(array $a, array $b): int => $b['time'] <=> $a['time']);

        $rows = [];
        foreach (array_slice($hosts, 0, 10, true) as $host => $total) {
            $rows[] = ['host' => (string) $host, 'calls' => $total['calls'], 'ms' => self::round($total['time'] * 1000.0)];
        }

        return $rows;
    }

    /**
     * The requested path, for a request no route matches or that ends before its route runs. Only
     * the first: a route can dispatch others itself (rest_do_request()).
     *
     * @param mixed $result
     * @param mixed $_server
     * @param mixed $request
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function startRoute($result, $_server, $request)
    {
        if (self::$route === null && $request instanceof \WP_REST_Request) {
            self::$route = $request->get_route();
        }

        return $result;
    }

    /**
     * The route as registered, so /items/12 and /items/13 count as one endpoint. Runs just before
     * the route's own code: known even when that code exits.
     *
     * @param mixed $result
     * @param mixed $_request
     * @param mixed $route
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function matchRoute($result, $_request, $route)
    {
        if (!self::$routeMatched && is_string($route)) {
            self::$route        = $route;
            self::$routeMatched = true;
        }

        return $result;
    }

    /**
     * @param mixed $response
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function addServerTiming($response)
    {
        // A refused request never reaches matchRoute(), its response still knows the route.
        if ($response instanceof \WP_REST_Response) {
            $matched = $response->get_matched_route();
            if ($matched !== '') {
                self::$route = $matched;
            }
        }

        if ($response instanceof \WP_REST_Response && current_user_can('manage_options')) {
            $response->header('Server-Timing', self::serverTiming());
        }

        return $response;
    }

    /** @psalm-api a WordPress action callback */
    public static function logRequest(): void
    {
        if (!defined('LOOPRESS_PROFILE')) {
            return;
        }

        $elapsed    = self::elapsedMs();
        $sampleRate = self::sampleRate();
        $reasons    = self::reasons($elapsed, self::number('LOOPRESS_PROFILE'), $sampleRate, random_int(0, 999_999) / 1_000_000);
        if ($reasons === []) {
            return;
        }

        // JSON Lines: one object per line. json_encode() escapes any newline inside a value, so a
        // record can never span two lines; invalid UTF-8 in a URL is replaced rather than failing.
        $line = wp_json_encode(self::record($elapsed, $reasons, $sampleRate), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
        if (is_string($line)) {
            if (array_diff($reasons, ['sample']) !== []) {
                self::append(self::logPath(), $line);
            }
            if (in_array('sample', $reasons, true)) {
                self::append(self::samplePath(), $line);
            }
        }
    }

    /**
     * Why a request gets a line, none for most. A sampled request keeps its `sample` mark even
     * when it is also slow: the sample must stay unbiased, or the median it gives would leave out
     * the slow end.
     *
     * @return list<'error'|'slow'|'sample'>
     */
    public static function reasons(float $elapsedMs, float $thresholdMs, float $sampleRate, float $draw): array
    {
        $status  = http_response_code();
        $reasons = [];
        if (is_int($status) && $status >= 500) {
            $reasons[] = 'error';
        }
        if ($elapsedMs >= $thresholdMs) {
            $reasons[] = 'slow';
        }
        if ($sampleRate > 0 && $draw < $sampleRate) {
            $reasons[] = 'sample';
        }

        return $reasons;
    }

    public static function logPath(): string
    {
        return WP_CONTENT_DIR . '/loopress/logs/profile.php';
    }

    public static function samplePath(): string
    {
        return WP_CONTENT_DIR . '/loopress/logs/profile-sample.php';
    }

    // A failure to write must never break the request it describes.
    public static function append(string $path, string $line): void
    {
        $dir = dirname($path);
        if (!is_dir($dir) && !wp_mkdir_p($dir)) {
            return;
        }

        $size = is_file($path) ? (int) filesize($path) : 0;
        if ($size >= self::MAX_LOG_BYTES) {
            self::rotate($path);
        }

        $file = @fopen($path, 'a'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen, WordPress.PHP.NoSilencedErrors.Discouraged -- an append to a local file on shutdown, where WP_Filesystem is not set up; an unwritable folder must not break the request
        if ($file === false) {
            return;
        }

        // Under the lock, on the open file itself: each line goes in whole, and whoever writes
        // first into a new file writes the guard. A size read before the lock can be the size of
        // the file another request has just rotated away, and the new one would have no guard.
        if (flock($file, LOCK_EX)) {
            $stat   = fstat($file);
            $prefix = $stat !== false && $stat['size'] === 0 ? self::LOG_GUARD : '';
            @fwrite($file, $prefix . $line . "\n"); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fwrite, WordPress.PHP.NoSilencedErrors.Discouraged -- same append; a full disk must not break the request
        }
        fclose($file); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above, releases the lock
    }

    /**
     * Moves the full file to <name>.1.php, once. Several requests see the cap crossed at the same
     * moment: without the lock, each renames in turn and the last one overwrites the full previous
     * file with the few lines written since. The one that gets the lock rotates, after checking the
     * file is still full; the others skip rotating and append to whichever file is current.
     */
    private static function rotate(string $path): void
    {
        $lock = @fopen(substr($path, 0, -4) . '.lock', 'c'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fopen, WordPress.PHP.NoSilencedErrors.Discouraged -- a lock file next to the log, WP_Filesystem has no flock()
        if ($lock === false) {
            return;
        }

        if (flock($lock, LOCK_EX | LOCK_NB)) {
            clearstatcache(true, $path);
            if (is_file($path) && filesize($path) >= self::MAX_LOG_BYTES) {
                @rename($path, substr($path, 0, -4) . '.1.php'); // phpcs:ignore WordPress.WP.AlternativeFunctions.rename_rename, WordPress.PHP.NoSilencedErrors.Discouraged -- an atomic local rename outside wp-admin, where WP_Filesystem is not set up
            }
            flock($lock, LOCK_UN);
        }
        fclose($lock); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_fclose -- pairs the fopen() above
    }

    // Read only once profiling is on (LOOPRESS_PROFILE), at the end of the request.
    public static function sampleRate(): float
    {
        $rate = get_option(self::SAMPLE_OPTION, self::DEFAULT_SAMPLE_RATE);

        return is_numeric($rate) ? max(0.0, min(1.0, (float) $rate)) : self::DEFAULT_SAMPLE_RATE;
    }

    private static function number(string $constant): float
    {
        $value = defined($constant) ? constant($constant) : 0;

        return is_numeric($value) ? (float) $value : 0.0;
    }

    public static function serverTiming(): string
    {
        $parts = ['wp;dur=' . self::ms(self::elapsedMs()) . ';desc="request, ' . self::queryCount() . ' queries, ' . self::memory() . 'MB peak"'];
        if (self::savesQueries()) {
            $parts[] = 'db;dur=' . self::ms(self::queryTime(0) * 1000.0);
        }
        if (self::$httpCalls > 0) {
            $parts[] = 'http;dur=' . self::ms(self::$httpTime * 1000.0) . ';desc="' . self::$httpCalls . ' outgoing calls"';
        }

        foreach (array_slice(self::costliest(), 0, self::MAX_TIMING_LABELS, true) as $label => $stat) {
            $parts[] = sprintf(
                '%s;dur=%s;desc="%s"',
                preg_replace('/[^A-Za-z0-9_-]+/', '-', $label) ?? 'label',
                self::ms($stat['self'] * 1000.0),
                self::describe($label, $stat),
            );
        }

        return implode(', ', $parts);
    }

    /**
     * One request's line. `sampleRate` only on a sampled one: each such line stands for
     * 1 / sampleRate requests. `dbMs` only with SAVEQUERIES, `action` only for admin-ajax.php,
     * `route` only for REST, `interrupted` only on code that never returned (exit, timeout, fatal).
     *
     * @param list<string> $reasons
     * @return array{time: string, reasons: list<string>, kind: string, action?: string, method: string, uri: string, route?: string, ms: float, queries: int, status: int|null, memoryMb: float, http: array{calls: int, ms: float, hosts: list<array{host: string, calls: int, ms: float}>}, sql: list<array{query: string, count: int, ms?: float, caller?: string}>, code: list<array{label: string, calls: int, totalMs: float, selfMs: float, selfQueries: int, interrupted?: true}>, sampleRate?: float, dbMs?: float}
     */
    public static function record(float $elapsedMs, array $reasons, float $sampleRate): array
    {
        $status = http_response_code();
        $record = [
            'time'     => gmdate('Y-m-d\\TH:i:s\\Z'),
            'reasons'  => $reasons,
            ...self::context(),
            'method'   => is_string($_SERVER['REQUEST_METHOD'] ?? null) ? $_SERVER['REQUEST_METHOD'] : 'CLI',
            // Query strings can carry search terms or tokens.
            'uri'      => explode('?', is_string($_SERVER['REQUEST_URI'] ?? null) ? $_SERVER['REQUEST_URI'] : '')[0],
            'ms'       => self::round($elapsedMs),
            'queries'  => self::queryCount(),
            'status'   => is_int($status) ? $status : null,
            'memoryMb' => self::round(memory_get_peak_usage() / 1048576),
            'http'     => ['calls' => self::$httpCalls, 'ms' => self::round(self::$httpTime * 1000.0), 'hosts' => self::httpHosts()],
            'sql'      => self::sql(),
            'code'     => [],
        ];
        if ($record['kind'] === 'rest' && self::$route !== null) {
            $record['route'] = self::$route;
        }
        if (in_array('sample', $reasons, true)) {
            $record['sampleRate'] = $sampleRate;
        }
        if (self::savesQueries()) {
            $record['dbMs'] = self::round(self::queryTime(0) * 1000.0);
        }

        foreach (self::costliest() as $label => $stat) {
            // Most hooks of a request cost nothing: listing them would bury the ones that do.
            if ($stat['total'] >= 0.0001 || $stat['queries'] > 0) {
                $code = [
                    'label'       => $label,
                    'calls'       => $stat['calls'],
                    'totalMs'     => self::round($stat['total'] * 1000.0),
                    'selfMs'      => self::round($stat['self'] * 1000.0),
                    'selfQueries' => $stat['queries'],
                ];
                if ($stat['interrupted'] > 0) {
                    $code['interrupted'] = true;
                }
                $record['code'][] = $code;
            }
        }

        return $record;
    }

    private static function round(float $value): float
    {
        return round($value, 1);
    }

    /** @return array<string, array{calls: int, total: float, self: float, queries: int, db: float, interrupted: int}> */
    private static function costliest(): array
    {
        $stats = self::stats();
        uasort($stats, static fn(array $a, array $b): int => $b['self'] <=> $a['self']);

        return $stats;
    }

    /** @return array<string, array{calls: int, total: float, self: float, queries: int, db: float, interrupted: int}> */
    public static function stats(): array
    {
        return self::$stats;
    }

    /** @param array{calls: int, total: float, self: float, queries: int, db: float, interrupted: int} $stat */
    private static function describe(string $label, array $stat): string
    {
        $text = sprintf('%s x%d total %sms self %sms %d own queries', $label, $stat['calls'], self::ms($stat['total'] * 1000.0), self::ms($stat['self'] * 1000.0), $stat['queries']);

        return self::savesQueries() ? $text . ' db ' . self::ms($stat['db'] * 1000.0) . 'ms' : $text;
    }

    // admin-ajax.php serves every plugin's ajax from one URL: its action tells them apart.
    /** @return array{kind: string, action?: string} */
    private static function context(): array
    {
        return match (true) {
            wp_doing_cron() => ['kind' => 'cron'],
            wp_doing_ajax() => ['kind' => 'ajax', 'action' => is_string($_REQUEST['action'] ?? null) ? sanitize_key($_REQUEST['action']) : '?'], // phpcs:ignore WordPress.Security.NonceVerification -- read for a log line only
            defined('REST_REQUEST') && REST_REQUEST === true => ['kind' => 'rest'],
            default => ['kind' => 'page'],
        };
    }

    private static function elapsedMs(): float
    {
        $start = $_SERVER['REQUEST_TIME_FLOAT'] ?? null;

        return is_float($start) ? (microtime(true) - $start) * 1000.0 : 0.0;
    }

    private static function queryCount(): int
    {
        // Null before WordPress sets it up, and in unit tests.
        /** @var \wpdb|null $wpdb */
        global $wpdb;

        return $wpdb->num_queries ?? 0;
    }

    private static function savesQueries(): bool
    {
        return defined('SAVEQUERIES') && SAVEQUERIES === true;
    }

    // Seconds spent in the queries logged since index $from: SAVEQUERIES keeps one
    // [sql, seconds, caller, ...] entry per query, in the same order num_queries counts them, from the
    // moment it was turned on.
    private static function queryTime(int $from): float
    {
        /** @var \wpdb|null $wpdb */
        global $wpdb;
        if (!self::savesQueries() || $wpdb === null) {
            return 0.0;
        }

        $time = 0.0;
        foreach (array_slice($wpdb->queries, max(0, $from - self::$queriesOffset)) as $query) {
            $time += $query[1];
        }

        return $time;
    }

    private static function memory(): string
    {
        return number_format(memory_get_peak_usage() / 1048576, 1, '.', '');
    }

    private static function ms(float $ms): string
    {
        return number_format($ms, 1, '.', '');
    }
}
