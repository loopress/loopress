<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Update\RestApi;

use Loopress\Tests\Stubs\RestRequest;
use Brain\Monkey\Functions;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Update\RestApi\UsageStatsController;
use Loopress\Update\UsageStats;

class UsageStatsControllerTest extends BrainMonkeyTestCase
{
    private UsageStatsController $controller;

    protected function setUp(): void
    {
        parent::setUp();
        $this->controller = new UsageStatsController();
    }

    public function test_get_consent_is_null_until_the_admin_answers(): void
    {
        Functions\when('get_option')->alias(static fn(string $name, mixed $fallback = false): mixed => $fallback);

        $this->assertSame(['enabled' => null], $this->controller->get_consent()->get_data());
    }

    public function test_get_consent_reports_an_opt_out(): void
    {
        Functions\when('get_option')->justReturn('0');

        $this->assertSame(['enabled' => false], $this->controller->get_consent()->get_data());
    }

    public function test_get_consent_reports_an_opt_in(): void
    {
        Functions\when('get_option')->justReturn('1');

        $this->assertSame(['enabled' => true], $this->controller->get_consent()->get_data());
    }

    public function test_update_consent_persists_and_echoes_the_new_value(): void
    {
        Functions\expect('update_option')->once()->with(UsageStats::OPTION, 0)->andReturn(true);
        Functions\when('get_option')->justReturn(0);

        $response = $this->controller->update_consent(RestRequest::with(['enabled' => false]));

        $this->assertSame(['enabled' => false], $response->get_data());
        $this->assertSame(200, $response->status);
    }

    public function test_update_consent_fails_when_the_first_opt_out_did_not_persist(): void
    {
        // An absent option reads as disabled: only the stored answer proves the opt-out was saved.
        Functions\when('update_option')->justReturn(false);
        Functions\when('get_option')->alias(static fn(string $name, mixed $fallback = false): mixed => $fallback);

        $response = $this->controller->update_consent(RestRequest::with(['enabled' => false]));

        $this->assertSame(500, $response->status);
    }

    public function test_update_consent_fails_when_the_opt_in_did_not_persist(): void
    {
        Functions\when('update_option')->justReturn(false);
        Functions\when('get_option')->alias(static fn(string $name, mixed $fallback = false): mixed => $fallback);

        $response = $this->controller->update_consent(RestRequest::with(['enabled' => true]));

        $this->assertSame(500, $response->status);
    }
}
