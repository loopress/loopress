<?php

declare(strict_types=1);

namespace Loopress\Settings;

use Loopress\Api\ApiNamespace;
use Loopress\Logs\RequestLog;
use Loopress\Logs\SqlQueries;
use Loopress\Sentry\Consent;
use Loopress\Shared\AutoloadedOptions;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use Loopress\SiteReport\ErrorReporter;
use Loopress\SiteReport\SiteToken;
use Loopress\Update\UsageStats;
use WP_REST_Response;

/**
 * One reset button for every Loopress setting, not one per feature: add a new feature's
 * option constant to RESETTABLE_OPTIONS below when it grows one, rather than giving each
 * feature its own reset endpoint.
 * @psalm-api
 */
final class SettingsController
{
    use RequiresManageOptionsCapability;

    private const array RESETTABLE_OPTIONS = [
        Consent::OPTION,
        ApiNamespace::OPTION,
        ApiNamespace::PREVIOUS_OPTION,
        UsageStats::OPTION,
        // The cron events unschedule themselves on their next run once the token is gone.
        SiteToken::OPTION,
        SiteToken::URL_OPTION,
        SiteToken::CONNECTION_OPTION,
        ErrorReporter::HOUR_OPTION,
        ErrorReporter::PROBLEM_OPTION,
        ErrorReporter::GAPS_OPTION,
        ErrorReporter::FORMAT_OPTION,
    ];

    // On a multisite these feed the logs every site shares: network administrators only, as in
    // LogsController.
    private const array PROFILING_OPTIONS = [
        RequestLog::THRESHOLD_OPTION,
        RequestLog::SAMPLE_OPTION,
        RequestLog::AUTOMATIC_RATE_OPTION,
        SqlQueries::DEBUG_OPTION,
    ];

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/settings', [
            'methods'             => 'DELETE',
            'callback'            => [$this, 'reset'],
            'permission_callback' => $this->permissionCallback(),
        ]);
    }

    public function reset(): WP_REST_Response
    {
        $options = self::RESETTABLE_OPTIONS;
        if (!is_multisite() || current_user_can('manage_network_options')) {
            $options = [...$options, ...self::PROFILING_OPTIONS];
        }
        foreach ($options as $option) {
            delete_option($option);
        }
        // Consent::OPTION is one of them: the next request creates it again, undecided.
        delete_option(AutoloadedOptions::MARKER_OPTION);

        return new WP_REST_Response(['reset' => true], 200);
    }
}
