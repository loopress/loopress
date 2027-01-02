<?php

declare(strict_types=1);

namespace Loopress\SiteReport;

use Loopress\Logs\ProfileLog;
use Loopress\Logs\RequestLog;
use Loopress\Pushes\PushLog;
use Loopress\Shared\Narrow;

/**
 * The hourly report of errors and performance, POST /performance-reports. It remembers the last hour the api accepted
 * and sends every closed hour since, oldest first: WP-cron only runs when the site gets visits.
 * Unlike the site report it waits for the answer, no visitor waits on a cron run.
 *
 * Nothing is sent on a multisite, whose logs hold every site of the network.
 */
final readonly class ErrorReporter
{
    public const string CRON_HOOK = 'loopress_error_report';

    // Start of the last hour sent. Not autoloaded, like the one below.
    public const string HOUR_OPTION = 'loopress_error_report_hour';

    // Why the api refused the last report, shown in Settings, Console.
    public const string PROBLEM_OPTION = 'loopress_error_report_problem';

    // The hours nobody measured, profiling being off: [first, last] starts of hour, the last one
    // null while it is still off. Kept apart from HOUR_OPTION, which a late answer writes.
    public const string GAPS_OPTION = 'loopress_error_report_gaps';

    // What the last hours sent held. Below FORMAT, those the logs still hold are sent again.
    public const string FORMAT_OPTION = 'loopress_error_report_format';

    // 2: traffic and code, with the errors. 3: 2027.0.0 marked an already connected site as up to
    // date, so the hours it logged before its first report were never sent.
    private const int FORMAT = 3;

    private const int HOURS_PER_REQUEST = 12;

    private const int REQUESTS_PER_RUN = 4;

    private const int MAX_BODY_BYTES = 256 * 1024;

    // The api keeps 30 days and refuses older hours.
    private const int MAX_AGE = 30 * 24 * 3600 - 3600;

    public function __construct(private PushLog $pushLog = new PushLog()) {}

    /**
     * False when WordPress could not store the event. $connectedBefore is false when a token is
     * being saved.
     */
    public static function schedule(bool $connectedBefore = false): bool
    {
        if (is_multisite()) {
            return true;
        }
        // add_option() keeps a known hour. A new connection starts at the current one: it is marked
        // as up to date, nothing older is sent. A site connected before is not marked, so that its
        // first report goes back to the oldest hour the logs hold.
        if (add_option(self::HOUR_OPTION, self::currentHour(time()) - ReportHours::HOUR, '', false) && !$connectedBefore) {
            add_option(self::FORMAT_OPTION, self::FORMAT, '', false);
        }
        if (wp_next_scheduled(self::CRON_HOOK) !== false) {
            return true;
        }

        return wp_schedule_event(time() + HOUR_IN_SECONDS, 'hourly', self::CRON_HOOK) === true;
    }

    public static function unschedule(): void
    {
        wp_clear_scheduled_hook(self::CRON_HOOK);
        self::forget();
    }

    /** The next schedule() starts again from its own hour. */
    public static function forget(): void
    {
        delete_option(self::HOUR_OPTION);
        delete_option(self::PROBLEM_OPTION);
        delete_option(self::GAPS_OPTION);
        delete_option(self::FORMAT_OPTION);
    }

    /**
     * The hours profiling was off, the one it is turned off in and the one it is turned on in
     * included, are never sent. The measured hours still waiting before them are.
     */
    public static function thresholdChanged(mixed $before, mixed $after): void
    {
        $last = get_option(self::HOUR_OPTION);
        if (!is_numeric($last) || ($before === RequestLog::OFF) === ($after === RequestLog::OFF)) {
            return;
        }
        if ($after === RequestLog::OFF) {
            self::openGap(self::currentHour(time()), (int) $last);
        } else {
            self::closeGap(self::currentHour(time()));
        }
    }

    /** Static: a cron callback, run without the container. */
    public static function report(): void
    {
        (new self())->send(time());
    }

    public function send(int $now): void
    {
        $token = SiteToken::get();
        if ($token === '') {
            self::unschedule();

            return;
        }
        if (is_multisite()) {
            return;
        }
        $connection = SiteToken::connection();

        $current = self::currentHour($now);
        $last = get_option(self::HOUR_OPTION);
        // Gone (settings reset, then connected again before the event removed itself): start over.
        if (!is_numeric($last)) {
            update_option(self::HOUR_OPTION, $current - ReportHours::HOUR, false);
            update_option(self::FORMAT_OPTION, self::FORMAT, false);

            return;
        }
        // Profiling turned off by LOOPRESS_PROFILE in wp-config.php calls no hook: seen here only.
        if (RequestLog::thresholdMs() === null) {
            self::openGap((int) $last + ReportHours::HOUR, (int) $last);

            return;
        }
        $gaps = self::gaps();
        if ($gaps !== [] && end($gaps)[1] === null) {
            self::closeGap($current);
            $gaps = self::gaps();
        }
        if (Narrow::int(get_option(self::FORMAT_OPTION, 0)) < self::FORMAT) {
            $last = self::rewind((int) $last, $gaps);
        }
        // Taken before anything is read from the logs.
        $logs = ReportHours::rotationStamp();
        $from = max((int) $last + ReportHours::HOUR, ReportHours::firstCompleteHour(ProfileLog::logPath()), self::currentHour($now - self::MAX_AGE) + ReportHours::HOUR);
        foreach ($gaps as [$first, $end]) {
            if ($end !== null && $from >= $first && $from <= $end) {
                $from = $end + ReportHours::HOUR;
            }
        }
        if ($from >= $current) {
            return;
        }
        // Up to the next gap only: the run after this one starts over it.
        $until = min($current, $from + self::REQUESTS_PER_RUN * self::HOURS_PER_REQUEST * ReportHours::HOUR);
        foreach ($gaps as [$first]) {
            if ($first > $from) {
                $until = min($until, $first);
            }
        }

        $hours  = ReportHours::between($from, $until);
        $pushes = $this->pushLog->dates();
        // A log rotated while it was read: lines may be missing, the next run reads again.
        if (ReportHours::rotationStamp() !== $logs) {
            return;
        }
        foreach (array_chunk($hours, self::HOURS_PER_REQUEST) as $chunk) {
            if (!$this->post($token, $connection, $pushes, $chunk)) {
                return;
            }
        }
    }

    /**
     * True when the api took the hours, which then are never sent again. A network error, a 429
     * or a 5xx says nothing: the next run tries again. A 400, 401 or 409 does too, with its reason
     * kept for the Settings tab until a report goes through.
     *
     * @param list<string> $pushes
     * @param list<array{hour: string, errors: list<array<string, mixed>>, ...}> $hours
     */
    private function post(string $token, string $connection, array $pushes, array $hours): bool
    {
        $count = count($hours);
        // 12 full hours weigh about 150 KB, unless the names are huge: send fewer hours.
        do {
            $body = (string) wp_json_encode(['url' => home_url(), 'pushes' => $pushes, 'hours' => $hours], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            $full = strlen($body) > self::MAX_BODY_BYTES && count($hours) > 1;
            if ($full) {
                array_pop($hours);
            }
        } while ($full);

        $response = wp_remote_post(ReportSender::endpoint('/performance-reports'), [
            'timeout'    => 5,
            'user-agent' => 'Loopress/' . LOOPRESS_VERSION,
            'headers'    => [
                'Authorization' => 'Bearer ' . $token,
                'Content-Type'  => 'application/json',
            ],
            'body'       => $body,
        ]);
        // Disconnected, or another token saved, while the api answered: this answer is about a
        // connection that is gone, and nothing more is sent with its token.
        wp_cache_delete(SiteToken::OPTION, 'options');
        if (is_wp_error($response) || SiteToken::get() !== $token || SiteToken::connection() !== $connection) {
            return false;
        }

        $code = (int) wp_remote_retrieve_response_code($response);
        if ($code >= 200 && $code < 300) {
            $sent = strtotime($hours[count($hours) - 1]['hour'] ?? '');
            // An overlapping run may have gone further meanwhile: never back.
            wp_cache_delete(self::HOUR_OPTION, 'options');
            if ($sent !== false && $sent > Narrow::int(get_option(self::HOUR_OPTION, 0))) {
                update_option(self::HOUR_OPTION, $sent, false);
            }
            delete_option(self::PROBLEM_OPTION);

            // Cut for its size: the rest goes on the next run, or hours would be jumped over.
            return count($hours) === $count;
        }

        $expected = Narrow::string(Narrow::map(json_decode(wp_remote_retrieve_body($response), true))['expected'] ?? '');
        $problem  = match ($code) {
            400     => 'The console refused the report. Update Loopress Full to its latest version.',
            401     => 'The token was revoked or rotated in the console. Paste the new one.',
            409     => 'The token belongs to ' . ($expected !== '' ? $expected : 'another site') . ', not to this site.',
            default => null,
        };
        if ($problem !== null) {
            update_option(self::PROBLEM_OPTION, $problem, false);
        }

        return false;
    }

    /**
     * The last hour sent, moved back to before the oldest line the logs hold, once. Never before
     * the end of the first pause still recorded: openGap() may have dropped older ones.
     *
     * @param list<array{int, ?int}> $gaps
     */
    private static function rewind(int $last, array $gaps): int
    {
        $oldest = ReportHours::oldestHour();
        $back   = $oldest === null ? $last : max($oldest - ReportHours::HOUR, $gaps[0][1] ?? 0);
        if ($back < $last) {
            $last = $back;
            update_option(self::HOUR_OPTION, $last, false);
        }
        update_option(self::FORMAT_OPTION, self::FORMAT, false);

        return $last;
    }

    /** @return list<array{int, ?int}> oldest first */
    private static function gaps(): array
    {
        $stored = get_option(self::GAPS_OPTION, []);
        $gaps   = [];
        foreach (is_array($stored) ? $stored : [] as $gap) {
            if (is_array($gap) && is_int($gap[0] ?? null)) {
                $gaps[] = [$gap[0], is_int($gap[1] ?? null) ? $gap[1] : null];
            }
        }

        return $gaps;
    }

    private static function openGap(int $first, int $lastSent): void
    {
        $gaps = self::gaps();
        if ($gaps !== [] && end($gaps)[1] === null) {
            return;
        }
        // Those already behind the last hour sent are of no use anymore.
        $gaps   = array_values(array_filter($gaps, static fn(array $gap): bool => $gap[1] > $lastSent));
        $gaps[] = [$first, null];
        update_option(self::GAPS_OPTION, $gaps, false);
    }

    private static function closeGap(int $end): void
    {
        $gaps  = self::gaps();
        $open  = array_pop($gaps);
        $first = $open[0] ?? 0;
        // None open: turned off since an unknown hour, but not before the end of the last gap, when
        // it was on. That gap may be this very one, closed by the cron before the option's hook ran,
        // in this hour or just before it turned: it is complete then, and this hour is measured.
        if ($open !== null && $open[1] !== null) {
            $gaps[] = $open;
            $first  = $open[1];
            if ($first >= $end - ReportHours::HOUR) {
                return;
            }
        }
        $gaps[] = [$first, $end];
        update_option(self::GAPS_OPTION, $gaps, false);
    }

    private static function currentHour(int $time): int
    {
        return $time - $time % ReportHours::HOUR;
    }
}
