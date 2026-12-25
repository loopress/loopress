<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\SiteReport;

use Brain\Monkey\Functions;
use Loopress\Logs\RequestLog;
use Loopress\SiteReport\ErrorReporter;
use Loopress\SiteReport\SiteReportModule;
use Loopress\SiteReport\SiteToken;
use Loopress\SiteReport\SiteTokenController;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;

class SiteReportModuleTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    protected function setUp(): void
    {
        parent::setUp();
        if (!defined('HOUR_IN_SECONDS')) {
            define('HOUR_IN_SECONDS', 3600);
        }
        Functions\when('is_multisite')->justReturn(false);
        Functions\when('add_option')->justReturn(true);
    }

    public function test_boot_never_reads_the_token(): void
    {
        Functions\expect('get_option')->never();
        Functions\expect('add_action')->once()->with('rest_api_init', \Mockery::type(\Closure::class));
        Functions\expect('add_action')->once()->with(SiteReportModule::CRON_HOOK, [SiteReportModule::class, 'report']);
        Functions\expect('add_action')->once()->with(ErrorReporter::CRON_HOOK, [ErrorReporter::class, 'report']);
        Functions\expect('add_action')->once()->with('update_option_' . RequestLog::THRESHOLD_OPTION, [ErrorReporter::class, 'thresholdChanged'], 10, 2);

        (new SiteReportModule(new SiteTokenController()))->boot();
        $this->addToAssertionCount(1);
    }

    public function test_schedules_both_reports_once(): void
    {
        Functions\when('wp_next_scheduled')->justReturn(false);
        Functions\expect('wp_schedule_event')->once()->with(\Mockery::type('int'), 'twicedaily', SiteReportModule::CRON_HOOK)->andReturn(true);
        Functions\expect('wp_schedule_event')->once()->with(\Mockery::type('int'), 'hourly', ErrorReporter::CRON_HOOK)->andReturn(true);

        SiteReportModule::schedule();
        $this->addToAssertionCount(1);
    }

    public function test_does_not_schedule_twice(): void
    {
        Functions\when('wp_next_scheduled')->justReturn(1234);
        Functions\expect('wp_schedule_event')->never();

        SiteReportModule::schedule();
        $this->addToAssertionCount(1);
    }

    public function test_report_without_a_token_unschedules_itself(): void
    {
        Functions\when('get_option')->justReturn('');
        Functions\expect('wp_clear_scheduled_hook')->once()->with(SiteReportModule::CRON_HOOK);
        Functions\expect('wp_clear_scheduled_hook')->once()->with(ErrorReporter::CRON_HOOK);
        Functions\expect('delete_option')->times(3);
        Functions\expect('wp_remote_post')->never();

        SiteReportModule::report();
        $this->addToAssertionCount(1);
    }

    public function test_report_with_a_token_posts_without_blocking(): void
    {
        Functions\when('get_option')->alias(static fn(string $name): string => $name === SiteToken::OPTION ? 'lps_site_abc' : '');
        Functions\when('home_url')->justReturn('https://example.com');
        Functions\when('get_bloginfo')->justReturn('6.8.3');
        Functions\when('get_site_transient')->justReturn(false);
        Functions\when('get_transient')->justReturn(false);
        Functions\when('get_plugins')->justReturn([]);
        Functions\when('wp_get_theme')->justReturn(new class() {
            public function get_stylesheet(): string
            {
                return 'twentytwentyfive';
            }

            public function get(): string
            {
                return '1.3';
            }
        });
        Functions\when('wp_json_encode')->alias('json_encode');
        Functions\expect('wp_clear_scheduled_hook')->never();
        // A site connected before the hourly report gets its event from this run.
        Functions\expect('wp_next_scheduled')->once()->with(ErrorReporter::CRON_HOOK)->andReturn(false);
        Functions\expect('wp_schedule_event')->once()->with(\Mockery::type('int'), 'hourly', ErrorReporter::CRON_HOOK)->andReturn(true);
        Functions\expect('wp_remote_post')->once()->with(
            'https://api.loopress.dev/site-reports',
            \Mockery::on(static fn(array $args): bool => $args['blocking'] === false && self::at($args, 'headers', 'Authorization') === 'Bearer lps_site_abc'),
        );

        SiteReportModule::report();
        $this->addToAssertionCount(1);
    }
}
