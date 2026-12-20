<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pushes;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use Loopress\Pushes\PushLog;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use WP_REST_Request;
use WP_REST_Response;

class PushLogTest extends BrainMonkeyTestCase
{
    /** @var array<string, mixed> In-memory wp_options. */
    private array $options = [];

    /** @var array<string, mixed> What each loopress/v1 GET route currently answers. */
    private array $routes = [];
    private bool $denied = false;

    private string $homeUrl = 'https://prod.test';

    private string $lockPath = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->lockPath = sys_get_temp_dir() . '/loopress-push-log-test-' . getmypid() . '.lock';

        Functions\when('get_option')->alias(fn (string $name, mixed $fallback = false): mixed => $this->options[$name] ?? $fallback);
        Functions\when('update_option')->alias(function (string $name, mixed $value): bool {
            $this->options[$name] = $value;
            return true;
        });
        Functions\when('home_url')->alias(fn (): string => $this->homeUrl);
        Functions\when('wp_get_current_user')->justReturn((object) ['display_name' => 'Site Admin']);
        Functions\when('rest_get_authenticated_app_password')->justReturn(null);
        Functions\when('wp_json_encode')->alias(static fn (mixed $data): string|false => json_encode($data));
        Functions\when('rest_do_request')->alias(
            fn (WP_REST_Request $request): WP_REST_Response => $this->denied
                ? new WP_REST_Response(['code' => 'rest_forbidden'], 403)
                : new WP_REST_Response($this->routes[$request->get_route()] ?? null),
        );
    }

    protected function tearDown(): void
    {
        if (is_file($this->lockPath)) {
            unlink($this->lockPath);
        }
        parent::tearDown();
    }

    public function test_record_logs_the_push_newest_first(): void
    {
        $log = new PushLog($this->lockPath);
        $log->record('acf:push');
        $entry = $log->record('menu:push');

        $this->assertSame('Menus', $entry['label']);
        $this->assertSame('Site Admin', $entry['user']);
        $this->assertSame(['menu:push', 'acf:push'], array_column($log->summary()['entries'], 'resource'));
    }

    public function test_the_log_keeps_the_last_fifty_pushes(): void
    {
        $log = new PushLog($this->lockPath);
        for ($i = 0; $i < 55; $i++) {
            $log->record('acf:push');
        }

        $this->assertCount(50, $log->summary()['entries']);
    }

    public function test_drift_is_false_until_the_resource_changes_outside_a_push(): void
    {
        $this->routes['/loopress/v1/menus'] = [['slug' => 'main', 'revision' => 'a']];
        $log = new PushLog($this->lockPath);
        $log->record('menu:push');

        $this->assertFalse($log->summary()['resources'][0]['drift']);
        $this->assertFalse($log->summary()['resources'][0]['changedOutside']);

        $this->routes['/loopress/v1/menus'] = [['slug' => 'main', 'revision' => 'b']];
        $this->assertTrue($log->summary()['resources'][0]['drift']);

        // A new push takes the changed state as the new baseline.
        $log->record('menu:push');
        $this->assertFalse($log->summary()['resources'][0]['drift']);
    }

    public function test_drift_is_unknown_when_the_current_state_cannot_be_read(): void
    {
        $this->routes['/loopress/v1/menus'] = [['slug' => 'main', 'revision' => 'a']];
        $log = new PushLog($this->lockPath);
        $log->record('menu:push');

        // A scheduled run has no admin session: the route answers 403, which is not a change.
        $this->denied = true;
        $this->assertNull($log->summary()['resources'][0]['drift']);

        $this->routes['/loopress/v1/menus'] = [['slug' => 'main', 'revision' => 'b']];
        $this->assertNull($log->summary()['resources'][0]['drift']);
    }

    public function test_drift_is_unknown_for_a_resource_without_routes(): void
    {
        $log = new PushLog($this->lockPath);
        $log->record('option:push');

        $resource = $log->summary()['resources'][0];
        $this->assertNull($resource['drift']);
        $this->assertSame('lps option push', $resource['command']);
    }

    public function test_each_resource_is_summarised_by_its_latest_push(): void
    {
        $log = new PushLog($this->lockPath);
        $log->record('acf:push');
        $log->record('menu:push');
        $log->record('acf:push');

        $this->assertSame(['acf:push', 'menu:push'], array_column($log->summary()['resources'], 'resource'));
    }

    public function test_full_features_add_their_resources_through_the_filter(): void
    {
        Filters\expectApplied(PushLog::RESOURCES_FILTER)->andReturnUsing(
            static fn (array $resources): array => $resources + ['snippet:push' => ['label' => 'Snippets', 'routes' => [], 'screens' => ['wpcode']]],
        );

        $this->assertArrayHasKey('snippet:push', PushLog::resources());
        $this->assertSame('snippet:push', PushLog::resourceForScreen('toplevel_page_wpcode'));
    }

    public function test_native_screens_map_to_the_push_command_that_owns_them(): void
    {
        $this->assertSame('acf:push', PushLog::resourceForScreen('edit-acf-field-group'));
        $this->assertSame('acf:push', PushLog::resourceForScreen('acf-taxonomy'));
        $this->assertSame('menu:push', PushLog::resourceForScreen('nav-menus'));
        $this->assertSame('form:push', PushLog::resourceForScreen('wpforms_page_wpforms-builder'));
        $this->assertNull(PushLog::resourceForScreen('edit-post'));
    }

    public function test_last_push_is_null_for_a_resource_never_pushed(): void
    {
        $log = new PushLog($this->lockPath);
        $log->record('acf:push');

        $this->assertNull($log->lastPush('menu:push'));
        $this->assertSame('acf:push', $log->lastPush('acf:push')['resource'] ?? null);
    }

    public function test_drift_is_unknown_when_the_site_url_changed_since_the_push(): void
    {
        $this->routes['/loopress/v1/menus'] = [['slug' => 'main']];
        $log = new PushLog($this->lockPath);
        $log->record('menu:push');

        // A database restored or cloned to staging: the fingerprint belongs to another site.
        $this->homeUrl = 'https://staging.test';
        $this->routes['/loopress/v1/menus'] = [['slug' => 'other']];
        $this->assertNull($log->summary()['resources'][0]['drift']);

        $log->record('menu:push');
        $this->assertFalse($log->summary()['resources'][0]['drift']);
    }

    public function test_drift_is_unknown_when_a_plugin_version_changed_since_the_push(): void
    {
        $log = new PushLog($this->lockPath);

        // Pushed while ACF was at another version: the routes may answer differently now.
        $this->options[PushLog::OPTION] = [
            'entries'      => [['resource' => 'menu:push', 'label' => 'Menus', 'at' => 'x', 'user' => 'u', 'appPassword' => null]],
            'fingerprints' => ['menu:push' => ['hash' => 'old', 'url' => $this->homeUrl, 'versions' => ['acf' => '0.0.1']]],
        ];
        $this->routes['/loopress/v1/menus'] = [['slug' => 'changed']];
        $this->assertNull($log->summary()['resources'][0]['drift']);

        $log->record('menu:push');
        $this->assertFalse($log->summary()['resources'][0]['drift']);
    }

    public function test_a_fingerprint_stored_without_url_or_versions_reads_as_unknown(): void
    {
        $this->options[PushLog::OPTION] = [
            'entries'      => [['resource' => 'menu:push', 'label' => 'Menus', 'at' => 'x', 'user' => 'u', 'appPassword' => null]],
            'fingerprints' => ['menu:push' => 'abc'],
        ];

        $this->assertNull((new PushLog($this->lockPath))->summary()['resources'][0]['drift']);
    }
}
