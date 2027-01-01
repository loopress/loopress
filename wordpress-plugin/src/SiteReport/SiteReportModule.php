<?php

declare(strict_types=1);

namespace Loopress\SiteReport;

use Loopress\Contract\Module;
use Loopress\Logs\RequestLog;

/**
 * Registers the settings route, the twice-daily report and the hourly errors report. Their events
 * are scheduled when a token is saved and cleared on disconnect. An update from a version without
 * the hourly report saves no token: boot adds its event when the twice-daily one is there, which
 * says the site is connected without reading the (not autoloaded) token option.
 */
final readonly class SiteReportModule implements Module
{
    public const string CRON_HOOK = 'loopress_site_report';

    /** @psalm-api built by the DI container */
    public function __construct(private SiteTokenController $controller) {}

    public function boot(): void
    {
        add_action('rest_api_init', fn() => $this->controller->register_routes());
        add_action(self::CRON_HOOK, [self::class, 'report']);
        add_action(ErrorReporter::CRON_HOOK, [ErrorReporter::class, 'report']);
        add_action('update_option_' . RequestLog::THRESHOLD_OPTION, [ErrorReporter::class, 'thresholdChanged'], 10, 2);
        // Only where an update can be followed up without costing a visitor anything.
        if (is_admin() || wp_doing_cron()) {
            $this->scheduleMissingErrorReport();
        }
    }

    private function scheduleMissingErrorReport(): void
    {
        if (!is_multisite() && wp_next_scheduled(self::CRON_HOOK) !== false && wp_next_scheduled(ErrorReporter::CRON_HOOK) === false) {
            ErrorReporter::schedule(connectedBefore: true);
        }
    }

    /** Static: a cron callback, run without the container. */
    public static function report(): void
    {
        $token = SiteToken::get();
        // Cleared some other way (settings reset, option deleted): stop reporting.
        if ($token === '') {
            self::unschedule();

            return;
        }

        // Should boot() not have added the hourly event, this run does.
        ErrorReporter::schedule(connectedBefore: true);
        (new ReportSender())->sendInBackground($token);
    }

    /** False when WordPress could not store the event: no report would ever follow. */
    public static function schedule(): bool
    {
        $twiceDaily = wp_next_scheduled(self::CRON_HOOK) !== false
            || wp_schedule_event(time() + 12 * HOUR_IN_SECONDS, 'twicedaily', self::CRON_HOOK) === true;

        // Not part of the answer: a connection that works is not dropped over the hourly event,
        // which the twice-daily report schedules again.
        ErrorReporter::schedule();

        return $twiceDaily;
    }

    public static function unschedule(): void
    {
        wp_clear_scheduled_hook(self::CRON_HOOK);
        ErrorReporter::unschedule();
    }
}
