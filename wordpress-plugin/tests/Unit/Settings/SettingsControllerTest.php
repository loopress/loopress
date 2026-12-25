<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Settings;

use Brain\Monkey\Functions;
use Loopress\Api\ApiNamespace;
use Loopress\Logs\RequestLog;
use Loopress\Logs\SqlQueries;
use Loopress\Sentry\Consent;
use Loopress\Settings\SettingsController;
use Loopress\Shared\AutoloadedOptions;
use Loopress\SiteReport\ErrorReporter;
use Loopress\SiteReport\SiteToken;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Update\UsageStats;

class SettingsControllerTest extends BrainMonkeyTestCase
{
    private SettingsController $controller;

    protected function setUp(): void
    {
        parent::setUp();
        $this->controller = new SettingsController();
    }

    public function test_reset_keeps_the_network_profiling_settings_for_a_site_administrator(): void
    {
        Functions\when('is_multisite')->justReturn(true);
        Functions\when('current_user_can')->alias(static fn(string $capability): bool => $capability === 'manage_options');
        $deleted = [];
        Functions\when('delete_option')->alias(static function (string $option) use (&$deleted): bool {
            $deleted[] = $option;

            return true;
        });

        $this->controller->reset();

        $this->assertContains(Consent::OPTION, $deleted);
        $this->assertNotContains(RequestLog::THRESHOLD_OPTION, $deleted);
        $this->assertNotContains(RequestLog::SAMPLE_OPTION, $deleted);
        $this->assertNotContains(SqlQueries::DEBUG_OPTION, $deleted);
    }

    public function test_reset_deletes_every_known_loopress_option(): void
    {
        Functions\when('is_multisite')->justReturn(false);
        $options = [
            Consent::OPTION,
            ApiNamespace::OPTION,
            ApiNamespace::PREVIOUS_OPTION,
            UsageStats::OPTION,
            SiteToken::OPTION,
            SiteToken::URL_OPTION,
            SiteToken::CONNECTION_OPTION,
            ErrorReporter::HOUR_OPTION,
            ErrorReporter::PROBLEM_OPTION,
            ErrorReporter::GAPS_OPTION,
            ErrorReporter::FORMAT_OPTION,
            RequestLog::THRESHOLD_OPTION,
            RequestLog::SAMPLE_OPTION,
            RequestLog::AUTOMATIC_RATE_OPTION,
            SqlQueries::DEBUG_OPTION,
            AutoloadedOptions::MARKER_OPTION,
        ];
        foreach ($options as $option) {
            Functions\expect('delete_option')->once()->with($option)->andReturn(true);
        }

        $response = $this->controller->reset();

        $this->assertSame(['reset' => true], $response->get_data());
        $this->assertSame(200, $response->status);
    }
}
