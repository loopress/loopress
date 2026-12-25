<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Shared\AutoloadedOptions;
use Loopress\Shared\Profiler;
use Loopress\Shared\SiteErrors;

/**
 * One line per request worth a look, on by default: slow (over thresholdMs()), failed (status 500
 * or more), drawn at random (sampleRate(): a fair picture of all the traffic, not only its slow
 * end), or one where the site's code threw (`exception`: Loopress catches it, so the status can
 * still be 200). The line says which. Covers cron, admin-ajax and pages, which no Server-Timing
 * header can.
 *
 * On top of what Shared\Profiler times: the response status, the peak memory, the outgoing HTTP
 * calls (a slow external API is a classic cause no SQL count shows) and the repeated SQL queries.
 * Written by ProfileLog, read by the Performance and Logs tabs. Only sums of it leave the site, once
 * it is connected to the console (SiteReport\ErrorReporter). No value of a SQL query is written,
 * only its shape.
 */
final class RequestLog
{
    // A number of ms, or OFF.
    public const string THRESHOLD_OPTION = 'loopress_profile_threshold';

    // Many WordPress pages take more than 200 ms: a lower default would log nearly all of them.
    public const int DEFAULT_THRESHOLD_MS = 500;

    public const string OFF = 'off';

    // A share between 0 and 1, or AUTOMATIC.
    public const string SAMPLE_OPTION = 'loopress_profile_sample_rate';

    public const string AUTOMATIC = 'auto';

    // The share AUTOMATIC draws now. An option of its own: a rotation never overwrites the choice
    // an administrator is saving.
    public const string AUTOMATIC_RATE_OPTION = 'loopress_profile_automatic_rate';

    private const float MIN_AUTOMATIC_RATE = 0.01;

    // How long AUTOMATIC wants a full sample log to last.
    private const float FULL_LOG_SECONDS = 86400.0;

    // The REST route that answers this request, as registered (`/shop/v1/items/(?P<id>[^/]+)`).
    private static ?string $route = null;

    // Set once $route is one WordPress matched, not only the requested path.
    private static bool $registered = false;

    // The request WordPress answers. Its code can dispatch others itself (rest_do_request()), even in
    // its permission check, and WordPress embeds more in the response (`_embed`).
    private static ?\WP_REST_Request $request = null;

    // Site code can fire `shutdown` itself: the request still gets one line, not one per shutdown.
    private static bool $logged = false;

    // Called before Plugin boots, to see as many queries as possible.
    public static function boot(): void
    {
        add_filter(AutoloadedOptions::FILTER, static fn(array $options): array => $options + [
            self::THRESHOLD_OPTION      => self::DEFAULT_THRESHOLD_MS,
            self::SAMPLE_OPTION         => self::AUTOMATIC,
            self::AUTOMATIC_RATE_OPTION => 1.0,
            SqlQueries::DEBUG_OPTION    => 0,
        ]);
        // WP-CLI sets REQUEST_METHOD to GET: its commands would be logged as pages, and the log
        // folder it creates, often as root, is one PHP can no longer write to.
        if (self::thresholdMs() === null || (defined('WP_CLI') && WP_CLI === true)) {
            return;
        }

        SqlQueries::startDebugging();
        add_filter('query', [SqlQueries::class, 'count'], PHP_INT_MAX);
        add_filter('rest_pre_dispatch', [self::class, 'startRoute'], PHP_INT_MAX, 3);
        add_filter('rest_dispatch_request', [self::class, 'matchRoute'], PHP_INT_MAX, 3);
        add_filter('rest_post_dispatch', [self::class, 'answerRoute'], PHP_INT_MAX, 3);
        add_action('shutdown', [self::class, 'logRequest'], PHP_INT_MAX);
    }

    /**
     * The requested path, for a request no route matches or that ends before its route runs.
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
        if (!self::$request instanceof \WP_REST_Request && $request instanceof \WP_REST_Request) {
            self::$request = $request;
            self::$route   = $request->get_route();
        }

        return $result;
    }

    /**
     * The route as registered, so /items/12 and /items/13 count as one endpoint. Runs just before
     * the route's own code: known even when that code exits.
     *
     * @param mixed $result
     * @param mixed $request
     * @param mixed $route
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function matchRoute($result, $request, $route)
    {
        if ($request === self::$request && is_string($route)) {
            self::$route      = $route;
            self::$registered = true;
        }

        return $result;
    }

    /**
     * A refused request never reaches matchRoute(), its response still knows the route.
     *
     * @param mixed $response
     * @param mixed $_server
     * @param mixed $request
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function answerRoute($response, $_server, $request)
    {
        if ($request === self::$request && $response instanceof \WP_REST_Response && $response->get_matched_route() !== '') {
            self::$route      = $response->get_matched_route();
            self::$registered = true;
        }

        return $response;
    }

    /** @psalm-api a WordPress action callback */
    public static function logRequest(): void
    {
        // Off can be saved by this very request, after boot() registered the callback.
        $threshold = self::thresholdMs();
        if (self::$logged || $threshold === null) {
            return;
        }
        self::$logged = true;

        $elapsed    = Profiler::elapsedMs();
        $sampleRate = self::sampleRate();
        $reasons    = self::reasons($elapsed, $threshold, $sampleRate, random_int(0, 999_999) / 1_000_000);
        if (self::hasErrorToLog($reasons)) {
            $reasons[] = 'exception';
        }
        if ($reasons === []) {
            return;
        }

        // JSON Lines: one object per line. json_encode() escapes any newline inside a value, so a
        // record can never span two lines; invalid UTF-8 in a URL is replaced rather than failing.
        // JSON_HEX_TAG: PHP parses the whole file before its guard line runs, and a `<?php` from a
        // route a visitor typed would make it a parse error, printed with display_errors.
        // Some php.ini set 17 digits, which writes 91.2 as 91.200000000000003.
        $precision = ini_set('serialize_precision', '-1'); // phpcs:ignore WordPress.PHP.IniSet.Risky -- for this one line, put back right after
        $line      = wp_json_encode(self::record($elapsed, $reasons, $sampleRate), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_HEX_TAG);
        if (is_string($precision)) {
            ini_set('serialize_precision', $precision); // phpcs:ignore WordPress.PHP.IniSet.Risky -- puts the site's own value back
        }
        if (is_string($line)) {
            if (array_diff($reasons, ['sample']) !== []) {
                ProfileLog::append(ProfileLog::logPath(), $line);
            }
            if (in_array('sample', $reasons, true)) {
                ProfileLog::append(ProfileLog::samplePath(), $line, [self::class, 'adjustAutomaticRate']);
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

    /**
     * Throttled only when the error is what would write the line to the main log: a slow or failed
     * request has its line anyway.
     *
     * @param list<string> $reasons
     */
    private static function hasErrorToLog(array $reasons): bool
    {
        $files = SiteErrors::filesToReport();

        return $files !== [] && (array_diff($reasons, ['sample']) !== [] || ErrorThrottle::allows($files));
    }

    // The share of requests drawn now, read at the end of the request.
    public static function sampleRate(): float
    {
        $rate = self::sampleSetting();

        return is_float($rate) ? $rate : self::automaticRate();
    }

    /** @return float|'auto' */
    public static function sampleSetting(): float|string
    {
        $rate = get_option(self::SAMPLE_OPTION, self::AUTOMATIC);

        return is_numeric($rate) ? max(0.0, min(1.0, (float) $rate)) : self::AUTOMATIC;
    }

    private static function automaticRate(): float
    {
        $rate = get_option(self::AUTOMATIC_RATE_OPTION, 1.0);

        return is_numeric($rate) ? max(self::MIN_AUTOMATIC_RATE, min(1.0, (float) $rate)) : 1.0;
    }

    /**
     * ProfileLog calls it when the sample log rotates, under the rotation lock: one write per
     * rotation, never one per request.
     */
    public static function adjustAutomaticRate(int $secondsCovered): void
    {
        if (self::sampleSetting() === self::AUTOMATIC) {
            update_option(self::AUTOMATIC_RATE_OPTION, self::nextRate(self::automaticRate(), $secondsCovered), true);
        }
    }

    // The rate at which the log that just filled up would have lasted FULL_LOG_SECONDS.
    public static function nextRate(float $rate, int $secondsCovered): float
    {
        return max(self::MIN_AUTOMATIC_RATE, min(1.0, round($rate * (float) $secondsCovered / self::FULL_LOG_SECONDS, 4)));
    }

    /**
     * One request's line. `sampleRate` only on a sampled one: each such line stands for
     * 1 / sampleRate requests. `dbMs` only with every query timed (SAVEQUERIES), `action` only for admin-ajax.php,
     * `route` only for REST, `registered` only when
     * that route or action exists, `interrupted` only on code that never returned (exit, timeout, fatal),
     * `errors` only when there are some.
     *
     * @param list<string> $reasons
     * @return array{time: string, reasons: list<string>, kind: string, action?: string, method: string, uri: string, route?: string, registered?: true, ms: float, queries: int, status: int|null, memoryMb: float, http: array{calls: int, ms: float, hosts: list<array{host: string, calls: int, ms: float}>}, sql: list<array{query: string, count: int, ms?: float, caller?: string}>, code: list<array{label: string, calls: int, totalMs: float, selfMs: float, selfQueries: int, interrupted?: true}>, sampleRate?: float, dbMs?: float, errors?: list<array{type: string, file: string, line?: int, label?: string, count: int}>}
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
            'queries'  => Profiler::queryCount(),
            'status'   => is_int($status) ? $status : null,
            'memoryMb' => self::round(memory_get_peak_usage() / 1048576),
            'http'     => self::http(),
            'sql'      => SqlQueries::worthALook(),
            'code'     => [],
        ];
        if ($record['kind'] === 'rest' && self::$route !== null) {
            $record['route'] = self::$route;
        }
        // Without it the route or action is a visitor's own text, which SiteReport never sends.
        $action = $record['kind'] === 'ajax' ? self::registeredAjaxAction() : null;
        if ($action !== null) {
            // As registered: sanitize_key() would merge `loadMore` with `loadmore`.
            $record['action'] = $action;
        }
        if (($record['kind'] === 'rest' && self::$registered) || $action !== null) {
            $record['registered'] = true;
        }
        if (in_array('sample', $reasons, true)) {
            $record['sampleRate'] = $sampleRate;
        }
        if (Profiler::timedEveryQuery()) {
            $record['dbMs'] = self::round(Profiler::queryTime(0) * 1000.0);
        }

        $errors = SiteErrors::report();
        if ($errors !== []) {
            $record['errors'] = $errors;
        }

        foreach (Profiler::costliest() as $label => $stat) {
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

    /** @return array{calls: int, ms: float, hosts: list<array{host: string, calls: int, ms: float}>} */
    private static function http(): array
    {
        $http  = Profiler::httpCalls();
        $hosts = [];
        foreach (array_slice($http['hosts'], 0, 10, true) as $host => $total) {
            $hosts[] = ['host' => (string) $host, 'calls' => $total['calls'], 'ms' => self::round($total['time'] * 1000.0)];
        }

        return ['calls' => $http['calls'], 'ms' => self::round($http['time'] * 1000.0), 'hosts' => $hosts];
    }

    // As admin-ajax.php builds the hook's name, from the action as received.
    private static function registeredAjaxAction(): ?string
    {
        $action = $_REQUEST['action'] ?? null; // phpcs:ignore WordPress.Security.NonceVerification, WordPress.Security.ValidatedSanitizedInput -- kept only when it names a registered hook

        return is_string($action) && (has_action("wp_ajax_{$action}") !== false || has_action("wp_ajax_nopriv_{$action}") !== false) ? $action : null;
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

    /**
     * In ms, null when profiling is off. The LOOPRESS_PROFILE constant wins over the option.
     * Anything but a number of 0 or more is off: `false` turns it off rather than log every
     * request, and `true` names no threshold.
     */
    public static function thresholdMs(): ?float
    {
        return self::threshold(self::thresholdLocked() ? constant('LOOPRESS_PROFILE') : get_option(self::THRESHOLD_OPTION, self::DEFAULT_THRESHOLD_MS));
    }

    // The site sets the threshold in wp-config.php: the option then changes nothing.
    public static function thresholdLocked(): bool
    {
        return defined('LOOPRESS_PROFILE');
    }

    public static function threshold(mixed $value): ?float
    {
        return (is_int($value) || is_float($value) || is_string($value)) && is_numeric($value) && (float) $value >= 0 && is_finite((float) $value) ? (float) $value : null;
    }

    private static function round(float $value): float
    {
        return round($value, 1);
    }
}
