<?php

declare(strict_types=1);

namespace Loopress\Shared;

/**
 * Times the site's own code (routes/, hooks/, blocks/) inside the wrappers Loopress already puts
 * around it, so a slow request tells WordPress, Loopress and the site's code apart.
 *
 * Per label (e.g. `route Catalog::get`): calls, total time, self time (minus the labels it
 * triggers itself, e.g. a site filter fired by get_the_title() inside a route), SQL queries, and
 * SQL time when SAVEQUERIES is on, both also without those labels'. Always collected (one
 * microtime() and one int read per call), shown as a Server-Timing header on REST responses, to
 * users who can manage_options (DevTools > Network > Timing). Nothing leaves the site.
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

    // The innermost code still running when the request ended: where a fatal error or a timeout hit.
    private static ?string $interruptedLabel = null;

    private static bool $booted = false;

    private static int $httpCalls = 0;

    private static float $httpTime = 0.0;

    private static ?float $httpStart = null;

    /** @var array<string, array{calls: int, time: float}> outgoing calls by host */
    private static array $httpHosts = [];

    // Queries run before SAVEQUERIES was turned on: $wpdb->queries starts after them.
    private static int $queriesOffset = 0;

    // A header past the web server's buffer (4 KB on some nginx) turns the response into a 502.
    private const int MAX_TIMING_LABELS = 10;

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
        } catch (\Throwable $e) {
            SiteErrors::caught($e, $label);

            throw $e;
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
            self::$interruptedLabel ??= self::$open[count(self::$open) - 1]['label'];
            self::close(true);
        }
    }

    public static function interruptedLabel(): ?string
    {
        return self::$interruptedLabel;
    }

    // Called once, before Plugin boots: Loopress's own boot is the first label.
    public static function boot(): void
    {
        if (self::$booted) {
            return;
        }
        self::$booted = true;

        add_filter('rest_post_dispatch', [self::class, 'addServerTiming'], PHP_INT_MAX);
        add_action('shutdown', [self::class, 'closeInterrupted'], PHP_INT_MIN);
        // Last filter before WordPress sends the request, and the action it fires once it has
        // the response: together, each call's duration. First on that action: a handler that
        // makes a call itself would otherwise restart the clock of the one that just ended.
        add_filter('pre_http_request', [self::class, 'startHttpCall'], PHP_INT_MAX);
        add_action('http_api_debug', [self::class, 'endHttpCall'], PHP_INT_MIN, 5);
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

    /**
     * @param mixed $response
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function addServerTiming($response)
    {
        if ($response instanceof \WP_REST_Response && current_user_can('manage_options')) {
            $response->header('Server-Timing', self::serverTiming());
        }

        return $response;
    }

    // SAVEQUERIES has just been turned on: the queries run so far are not in $wpdb->queries.
    public static function timeQueriesFromNow(): void
    {
        self::$queriesOffset = self::queryCount();
    }

    /** @return array{calls: int, time: float, hosts: array<string, array{calls: int, time: float}>} seconds, slowest host first */
    public static function httpCalls(): array
    {
        $hosts = self::$httpHosts;
        uasort($hosts, static fn(array $a, array $b): int => $b['time'] <=> $a['time']);

        return ['calls' => self::$httpCalls, 'time' => self::$httpTime, 'hosts' => $hosts];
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

    /** @return array<string, array{calls: int, total: float, self: float, queries: int, db: float, interrupted: int}> */
    public static function costliest(): array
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

    public static function elapsedMs(): float
    {
        $start = $_SERVER['REQUEST_TIME_FLOAT'] ?? null;

        return is_float($start) ? (microtime(true) - $start) * 1000.0 : 0.0;
    }

    public static function queryCount(): int
    {
        // Null before WordPress sets it up, and in unit tests.
        /** @var \wpdb|null $wpdb */
        global $wpdb;

        return $wpdb->num_queries ?? 0;
    }

    public static function savesQueries(): bool
    {
        return defined('SAVEQUERIES') && SAVEQUERIES === true;
    }

    // Seconds spent in the queries logged since index $from: SAVEQUERIES keeps one
    // [sql, seconds, caller, ...] entry per query, in the same order num_queries counts them, from the
    // moment it was turned on.
    public static function queryTime(int $from): float
    {
        if (!self::savesQueries()) {
            return 0.0;
        }

        $time = 0.0;
        foreach (array_slice(self::savedQueries(), max(0, $from - self::$queriesOffset)) as $query) {
            $time += $query[1];
        }

        return $time;
    }

    // False where the total would leave queries out: Query Monitor empties $wpdb->queries for the
    // visitors it shows nothing to.
    public static function timedEveryQuery(): bool
    {
        return self::savesQueries() && count(self::savedQueries()) >= self::queryCount() - self::$queriesOffset;
    }

    /**
     * $wpdb->queries, which WordPress declares with no default: null until a first query is saved,
     * and a db.php drop-in may never fill it.
     *
     * @return list<array{0: string, 1: float, 2: string, 3: float, 4: array<array-key, mixed>}>
     */
    public static function savedQueries(): array
    {
        /** @var \wpdb|null $wpdb */
        global $wpdb;
        $queries = $wpdb->queries ?? null;

        return is_array($queries) ? array_values($queries) : [];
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
