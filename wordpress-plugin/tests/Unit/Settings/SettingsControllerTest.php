<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Settings;

use Brain\Monkey\Functions;
use Loopress\Api\ApiNamespace;
use Loopress\Sentry\Consent;
use Loopress\Settings\SettingsController;
use Loopress\Shared\AutoloadedOptions;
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

    public function test_reset_deletes_every_known_loopress_option(): void
    {
        Functions\expect('delete_option')->once()->with(Consent::OPTION)->andReturn(true);
        Functions\expect('delete_option')->once()->with(ApiNamespace::OPTION)->andReturn(true);
        Functions\expect('delete_option')->once()->with(UsageStats::OPTION)->andReturn(true);
        Functions\expect('delete_option')->once()->with(AutoloadedOptions::MARKER_OPTION)->andReturn(true);

        $response = $this->controller->reset();

        $this->assertSame(['reset' => true], $response->get_data());
        $this->assertSame(200, $response->status);
    }
}
