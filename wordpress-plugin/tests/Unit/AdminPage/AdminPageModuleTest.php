<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\AdminPage;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use Loopress\AdminPage\AdminPageModule;
use Loopress\AdminPage\NotificationsController;
use Loopress\Pushes\PushLog;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use WP_Admin_Bar;

class AdminPageModuleTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    /** @var list<string> */
    private array $scripts = [];

    protected function setUp(): void
    {
        parent::setUp();
        Functions\stubTranslationFunctions();

        Functions\when('current_user_can')->justReturn(true);
        Functions\when('admin_url')->alias(static fn (string $path): string => "https://site.test/wp-admin/{$path}");
        Functions\when('wp_get_environment_type')->justReturn('staging');
        Functions\when('human_time_diff')->justReturn('5 mins');
        Functions\when('esc_url')->returnArg();
        Functions\when('is_admin')->justReturn(true);
    }

    public function test_admin_bar_links_to_loopress_and_shows_site_state_on_hover(): void
    {
        $log = $this->createMock(PushLog::class);
        $log->method('lastPush')->willReturn(['label' => 'ACF', 'at' => '2026-10-20T10:00:00+00:00']);
        $bar = new WP_Admin_Bar();

        (new AdminPageModule($log, new NotificationsController()))->addAdminBarNode($bar);

        self::assertSame('https://site.test/wp-admin/admin.php?page=loopress', self::at($bar->nodes, 'loopress', 'href'));
        self::assertSame('Version: ' . LOOPRESS_VERSION, self::at($bar->nodes, 'loopress-version', 'title'));
        self::assertSame('Environment: staging', self::at($bar->nodes, 'loopress-environment', 'title'));
        self::assertSame('Last push: ACF, 5 mins ago', self::at($bar->nodes, 'loopress-last-push', 'title'));
    }

    public function test_admin_bar_is_hidden_from_non_admins(): void
    {
        Functions\when('current_user_can')->justReturn(false);
        $bar = new WP_Admin_Bar();

        (new AdminPageModule($this->createMock(PushLog::class), new NotificationsController()))->addAdminBarNode($bar);

        self::assertSame([], $bar->nodes);
    }

    public function test_admin_bar_stays_in_wp_admin_unless_the_edition_turns_on_the_front_end(): void
    {
        Functions\when('is_admin')->justReturn(false);
        $module = new AdminPageModule($this->createMock(PushLog::class), new NotificationsController());

        $light = new WP_Admin_Bar();
        $module->addAdminBarNode($light);
        self::assertSame([], $light->nodes);

        Filters\expectApplied('loopress_admin_bar_on_front_end')->once()->andReturn(true);
        $full = new WP_Admin_Bar();
        $module->addAdminBarNode($full);
        self::assertSame('https://site.test/wp-admin/admin.php?page=loopress', self::at($full->nodes, 'loopress', 'href'));
    }

    public function test_settings_link_is_added_to_the_plugin_row_for_admins_only(): void
    {
        $module = new AdminPageModule($this->createMock(PushLog::class), new NotificationsController());

        $links = $module->addSettingsLink(['deactivate' => '<a>Deactivate</a>']);
        self::assertSame(['settings', 'deactivate'], array_keys($links));
        self::assertSame('<a href="https://site.test/wp-admin/admin.php?page=loopress">Settings</a>', $links['settings']);

        Functions\when('current_user_can')->justReturn(false);
        self::assertSame(['deactivate' => '<a>Deactivate</a>'], $module->addSettingsLink(['deactivate' => '<a>Deactivate</a>']));
    }

    public function test_boot_hooks_the_menu_the_admin_bar_and_the_scripts(): void
    {
        (new AdminPageModule($this->createMock(PushLog::class), new NotificationsController()))->boot();

        self::assertNotFalse(has_filter('plugin_action_links_' . LOOPRESS_PLUGIN_SLUG . '/loopress.php'));
        self::assertFalse(has_filter('plugin_action_links'));
        self::assertNotFalse(has_action('admin_menu'));
        self::assertNotFalse(has_action('admin_bar_menu'));
        self::assertNotFalse(has_action('admin_enqueue_scripts'));
    }

    public function test_the_menu_entry_is_for_admins_and_renders_the_react_root(): void
    {
        $page = null;
        Functions\when('add_menu_page')->alias(static function (string $title, string $menu, string $cap, string $slug, callable $render) use (&$page): void {
            $page = [$cap, $slug, $render];
        });
        $module = new AdminPageModule($this->createMock(PushLog::class), new NotificationsController());

        $module->addMenuPage();

        self::assertNotNull($page);
        self::assertSame(['manage_options', 'loopress'], [$page[0], $page[1]]);
        ob_start();
        $page[2]();
        self::assertSame('<div id="loopress-admin-root"></div>', ob_get_clean());
    }

    public function test_the_menu_icon_style_is_registered_and_enqueued(): void
    {
        $calls = [];
        Functions\when('wp_register_style')->alias(static function (string $handle) use (&$calls): void {
            $calls[] = "register {$handle}";
        });
        Functions\when('wp_enqueue_style')->alias(static function (string $handle) use (&$calls): void {
            $calls[] = "enqueue {$handle}";
        });
        Functions\when('wp_add_inline_style')->alias(static function (string $handle) use (&$calls): void {
            $calls[] = "css {$handle}";
        });

        (new AdminPageModule($this->createMock(PushLog::class), new NotificationsController()))->enqueueMenuIconStyle();

        self::assertSame(['register loopress-admin-icon', 'enqueue loopress-admin-icon', 'css loopress-admin-icon'], $calls);
    }

    public function test_the_app_script_loads_only_on_the_loopress_page_with_the_site_data(): void
    {
        /** @var array{string, string, string}|null $data */
        $data    = null;
        Functions\when('wp_enqueue_script')->alias(function (string $handle): void {
            $this->scripts[] = $handle;
        });
        Functions\when('wp_enqueue_style')->justReturn(null);
        Functions\when('wp_add_inline_style')->justReturn(null);
        $translations = [];
        Functions\when('wp_set_script_translations')->alias(static function (string $handle, string $domain) use (&$translations): bool {
            $translations[] = [$handle, $domain];

            return true;
        });
        Functions\when('get_file_data')->justReturn(['Version' => '2026.1.0']);
        Functions\when('get_rest_url')->alias(static fn(?int $blog = null, string $path = ''): string => 'https://site.test/wp-json/' . $path);
        Functions\when('wp_create_nonce')->justReturn('nonce');
        Functions\when('home_url')->justReturn('https://site.test');
        // Three months before the next minimum's first release: the announcement is on.
        Functions\when('current_datetime')->justReturn(new \DateTimeImmutable('2027-10-01 UTC'));
        Functions\when('get_option')->justReturn('F j, Y');
        Functions\when('wp_date')->alias(static fn(string $format, int $timestamp, \DateTimeZone $zone): string => (new \DateTimeImmutable('@' . $timestamp))->setTimezone($zone)->format($format));
        Functions\when('apply_filters')->alias(static fn(string $hook, array $value): array => $value + ['composerWritable' => false]);
        Functions\when('wp_json_encode')->alias(static fn(mixed $value): string|false => json_encode($value));
        Functions\when('wp_add_inline_script')->alias(static function (string $handle, string $js, string $position) use (&$data): void {
            $data = [$handle, $js, $position];
        });
        $module = new AdminPageModule($this->createMock(PushLog::class), new NotificationsController());

        $module->enqueueScripts('edit.php');
        self::assertSame([], $this->scripts);

        $module->enqueueScripts('toplevel_page_loopress');
        self::assertSame(['loopress-admin'], $this->scripts);
        self::assertSame([['loopress-admin', 'loopress']], $translations);
        self::assertNotNull($data);
        self::assertSame(['loopress-admin', 'before'], [$data[0], $data[2]]);
        self::assertStringStartsWith('window.loopressData = ', $data[1]);
        self::assertStringEndsWith(';', $data[1]);
        $payload = json_decode(substr($data[1], strlen('window.loopressData = '), -1), true);
        self::assertIsArray($payload);
        self::assertSame('https://site.test/wp-json/loopress/v1', $payload['apiUrl']);
        self::assertSame('nonce', $payload['nonce']);
        self::assertSame('2026.1.0', $payload['pluginVersion']);
        // The next minimum PHP and its dates, in UTC whatever the site's timezone.
        self::assertSame(['version' => '8.4', 'from' => 'January 2028', 'securityEnd' => 'December 31, 2027'], $payload['nextPhp']);
        self::assertSame('staging', $payload['environment']);
        // wp_localize_script() turned this into "": the frontend's `=== false` never matched.
        self::assertFalse($payload['composerWritable']);
        self::assertNull($payload['autoloadError']);
    }
}
