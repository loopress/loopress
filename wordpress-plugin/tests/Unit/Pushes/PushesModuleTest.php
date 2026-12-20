<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pushes;

use Brain\Monkey\Functions;
use Loopress\Pushes\PushLog;
use Loopress\Pushes\PushesController;
use Loopress\Pushes\PushesModule;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class PushesModuleTest extends BrainMonkeyTestCase
{
    private PushLog&MockObject $log;
    private PushesModule $module;

    protected function setUp(): void
    {
        parent::setUp();
        Functions\stubTranslationFunctions();
        Functions\when('apply_filters')->alias(static fn(string $hook, mixed $value = null): mixed => $value);
        Functions\when('human_time_diff')->justReturn('2 hours');
        $this->log    = $this->createMock(PushLog::class);
        $this->module = new PushesModule(new PushesController($this->log), $this->log);
    }

    private function onScreen(?string $id): void
    {
        Functions\when('get_current_screen')->justReturn($id === null ? null : (object) ['id' => $id]);
    }

    public function test_boot_registers_the_routes_and_the_managed_notice(): void
    {
        $this->module->boot();

        $this->assertNotFalse(has_action('rest_api_init'));
        $this->assertNotFalse(has_action('admin_notices'));
    }

    public function test_a_pushed_resource_screen_tells_the_developer_sees_edits_at_next_deployment(): void
    {
        $this->onScreen('nav-menus');
        $this->log->expects($this->once())->method('lastPush')->with('menu:push')->willReturn(['resource' => 'menu:push', 'label' => 'Menus', 'at' => '2026-01-01T00:00:00+00:00', 'user' => 'admin', 'appPassword' => null]);

        ob_start();
        $this->module->renderManagedNotice();
        $html = (string) ob_get_clean();

        $this->assertStringContainsString('notice-warning', $html);
        $this->assertStringContainsString('deploys the settings of this screen from the site&#039;s code (last time 2 hours ago)', $html);
        $this->assertStringNotContainsString('overwritten', $html);
    }

    public function test_no_notice_without_a_screen_a_managed_screen_or_a_push(): void
    {
        $this->log->method('lastPush')->willReturn(null);

        foreach ([null, 'dashboard', 'nav-menus'] as $screen) {
            $this->onScreen($screen);
            ob_start();
            $this->module->renderManagedNotice();
            $this->assertSame('', ob_get_clean(), (string) $screen);
        }
    }
}
