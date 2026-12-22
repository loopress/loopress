<?php

declare(strict_types=1);

namespace Loopress\Shared;

/**
 * Times the site's own code (routes/, hooks/, blocks/) inside the wrappers Loopress already puts
 * around it, so a slow request tells WordPress, Loopress and the site's code apart.
 *
 * Per label (e.g. `routes/catalog.php::get`): calls, total time, self time (minus the labels it
 * triggers itself, e.g. a site filter fired by get_the_title() inside a route), SQL queries, and
 * SQL time when SAVEQUERIES is on. Always collected (one microtime() and one int read per call),
 * only shown:
 * - as a Server-Timing header on REST responses, to users who can manage_options (DevTools >
 *   Network > Timing);
 * - as one line in wp-content/loopress/logs/profile.php, when LOOPRESS_PROFILE is defined, for a
 *   request that is slow (over LOOPRESS_PROFILE ms), failed (status 500 or more), or drawn at
 *   random (the SAMPLE_OPTION share, one in ten by default, set in the Settings tab: a fair
 *   picture of all the traffic, not only its slow end). The line says which of the three. Covers cron, admin-ajax
 *   and pages, which no header can. It also carries the response status, the peak memory and the
 *   outgoing HTTP calls (count and time): a slow external API is a classic cause no SQL count shows.
 *
 * A file of its own rather than debug.log: WordPress never caps nor rotates debug.log, and a
 * sampled profile would grow it for good. This one rotates at MAX_LOG_BYTES (one previous file
 * kept), is readable whatever WP_DEBUG_LOG says, and starts with `<?php exit; ?>` so opening it in
 * a browser shows nothing. An append, never the database: profiling matters most when MySQL is
 * the bottleneck.
 * Nothing leaves the site.
 *
 * ponytail: static, request-scoped state, the wrappers live in loaders built by the container and
 * this is the one thing they share. Move it into the container if a second consumer ever needs it.
 */
final class Profiler
{
    /** @var array<string, array{calls: int, total: float, self: float, queries: int, db: float}> */
    private static array $stats = [];

    /** @var list<float> time spent in nested labels, one entry per open measure() */
    private static array $childTime = [];

    private static bool $booted = false;

    private static int $httpCalls = 0;

    private static float $httpTime = 0.0;

    private static ?float $httpStart = null;

    public const string SAMPLE_OPTION = 'loopress_profile_sample_rate';

    public const float DEFAULT_SAMPLE_RATE = 0.1;

    // Two files of this size at most, the current one and the previous.
    public const int MAX_LOG_BYTES = 5 * 1024 * 1024;

    // Opened by a browser, the file runs this line and stops: the lines below are never served.
    public const string LOG_GUARD = "<?php exit; ?>\n";

    /**
     * @template T
     * @param callable(): T $callback
     * @return T
     */
    public static function measure(string $label, callable $callback): mixed
    {
        $start        = microtime(true);
        $queriesStart = self::queryCount();
        self::$childTime[] = 0.0;

        try {
            return $callback();
        } finally {
            $total    = microtime(true) - $start;
            $children = (float) array_pop(self::$childTime);
            if (self::$childTime !== []) {
                self::$childTime[] = (float) array_pop(self::$childTime) + $total;
            }

            $stat = self::$stats[$label] ?? ['calls' => 0, 'total' => 0.0, 'self' => 0.0, 'queries' => 0, 'db' => 0.0];
            ++$stat['calls'];
            $stat['total']   += $total;
            $stat['self']    += $total - $children;
            $stat['queries'] += self::queryCount() - $queriesStart;
            $stat['db']      += self::queryTime($queriesStart);
            self::$stats[$label] = $stat;
        }
    }

    // Called once, before Plugin boots: Loopress's own boot is the first label.
    public static function boot(): void
    {
        if (self::$booted) {
            return;
        }
        self::$booted = true;

        add_filter('rest_post_dispatch', [self::class, 'addServerTiming'], PHP_INT_MAX);
        add_action('shutdown', [self::class, 'logRequest'], PHP_INT_MAX);
        // Last filter before WordPress sends the request, and the action it fires once it has
        // the response (also when a filter answered instead): together, each call's duration.
        add_filter('pre_http_request', [self::class, 'startHttpCall'], PHP_INT_MAX);
        add_action('http_api_debug', [self::class, 'endHttpCall']);
    }

    /**
     * @param mixed $preempt
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function startHttpCall($preempt)
    {
        self::$httpStart = microtime(true);

        return $preempt;
    }

    /** @psalm-api a WordPress action callback */
    public static function endHttpCall(): void
    {
        ++self::$httpCalls;
        if (self::$httpStart !== null) {
            self::$httpTime += microtime(true) - self::$httpStart;
            self::$httpStart = null;
        }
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

    /** @psalm-api a WordPress action callback */
    public static function logRequest(): void
    {
        if (!defined('LOOPRESS_PROFILE')) {
            return;
        }

        $elapsed = self::elapsedMs();
        $reasons = self::reasons($elapsed, self::number('LOOPRESS_PROFILE'), self::sampleRate(), random_int(0, 999_999) / 1_000_000);
        if ($reasons !== '') {
            self::append(self::logPath(), '[' . gmdate('Y-m-d H:i:s') . ' UTC] ' . self::summary($elapsed, $reasons));
        }
    }

    /**
     * Why a request gets a line, comma-separated, empty for none. A sampled request keeps its
     * `sample` mark even when it is also slow: the sample must stay unbiased, or the median it
     * gives would leave out the slow end. The rate rides along to scale counts back to traffic.
     */
    public static function reasons(float $elapsedMs, float $thresholdMs, float $sampleRate, float $draw): string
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
            $reasons[] = 'sample:' . rtrim(rtrim(number_format($sampleRate, 6, '.', ''), '0'), '.');
        }

        return implode(',', $reasons);
    }

    public static function logPath(): string
    {
        return WP_CONTENT_DIR . '/loopress/logs/profile.php';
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
            // ponytail: two requests rotating at once can drop a few lines of the old file, fine for a profile.
            @rename($path, substr($path, 0, -4) . '.1.php'); // phpcs:ignore WordPress.WP.AlternativeFunctions.rename_rename, WordPress.PHP.NoSilencedErrors.Discouraged -- an atomic local rename outside wp-admin, where WP_Filesystem is not set up; a lost race is harmless
            $size = 0;
        }

        $prefix = $size === 0 ? self::LOG_GUARD : '';
        @file_put_contents($path, $prefix . $line . "\n", FILE_APPEND | LOCK_EX); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents, WordPress.PHP.NoSilencedErrors.Discouraged -- an append to a local file on shutdown, where WP_Filesystem is not set up; a full disk must not break the request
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

        foreach (self::stats() as $label => $stat) {
            $parts[] = sprintf(
                '%s;dur=%s;desc="%s"',
                preg_replace('/[^A-Za-z0-9_-]+/', '-', $label) ?? 'label',
                self::ms($stat['self'] * 1000.0),
                self::describe($label, $stat),
            );
        }

        return implode(', ', $parts);
    }

    public static function summary(float $elapsedMs, string $reasons = 'slow'): string
    {
        $line = sprintf('[Loopress profile] %s %s %s %sms %d queries', $reasons, self::context(), self::uri(), self::ms($elapsedMs), self::queryCount());
        if (self::savesQueries()) {
            $line .= ' db ' . self::ms(self::queryTime(0) * 1000.0) . 'ms';
        }
        $status = http_response_code();
        $line  .= sprintf(' status %d mem %sMB', is_int($status) ? $status : 0, self::memory());
        if (self::$httpCalls > 0) {
            $line .= sprintf(' http %d %sms', self::$httpCalls, self::ms(self::$httpTime * 1000.0));
        }

        $stats = self::stats();
        uasort($stats, static fn(array $a, array $b): int => $b['self'] <=> $a['self']);
        foreach ($stats as $label => $stat) {
            // Most hooks of a request cost nothing: listing them would bury the ones that do.
            if ($stat['total'] >= 0.0001 || $stat['queries'] > 0) {
                $line .= ' | ' . self::describe($label, $stat);
            }
        }

        return $line;
    }

    /** @return array<string, array{calls: int, total: float, self: float, queries: int, db: float}> */
    public static function stats(): array
    {
        return self::$stats;
    }

    /** @param array{calls: int, total: float, self: float, queries: int, db: float} $stat */
    private static function describe(string $label, array $stat): string
    {
        $text = sprintf('%s x%d total %sms self %sms %d queries', $label, $stat['calls'], self::ms($stat['total'] * 1000.0), self::ms($stat['self'] * 1000.0), $stat['queries']);

        return self::savesQueries() ? $text . ' db ' . self::ms($stat['db'] * 1000.0) . 'ms' : $text;
    }

    private static function context(): string
    {
        return match (true) {
            wp_doing_cron() => 'cron',
            wp_doing_ajax() => 'ajax ' . (is_string($_REQUEST['action'] ?? null) ? sanitize_key($_REQUEST['action']) : '?'), // phpcs:ignore WordPress.Security.NonceVerification -- read for a log line only
            defined('REST_REQUEST') && REST_REQUEST === true => 'rest',
            default => 'page',
        };
    }

    private static function uri(): string
    {
        $method = is_string($_SERVER['REQUEST_METHOD'] ?? null) ? $_SERVER['REQUEST_METHOD'] : 'CLI';
        $uri    = is_string($_SERVER['REQUEST_URI'] ?? null) ? $_SERVER['REQUEST_URI'] : '';

        return $method . ' ' . explode('?', $uri)[0]; // query strings can carry search terms or tokens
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
    // [sql, seconds, caller, ...] entry per query, in the same order num_queries counts them.
    private static function queryTime(int $from): float
    {
        /** @var \wpdb|null $wpdb */
        global $wpdb;
        if (!self::savesQueries() || $wpdb === null) {
            return 0.0;
        }

        $time = 0.0;
        foreach (array_slice($wpdb->queries, $from) as $query) {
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
