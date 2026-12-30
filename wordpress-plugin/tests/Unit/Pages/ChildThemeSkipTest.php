<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pages;

use Brain\Monkey\Functions;
use Loopress\Pages\ChildThemeSkip;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\DataProvider;

class ChildThemeSkipTest extends BrainMonkeyTestCase
{
    /** @var array<array-key, mixed> */
    private array $server;
    /** @var array<string, mixed> */
    private array $answers = [];
    private string $permalinks = '/%postname%/';
    private string $home = 'https://site.test';

    protected function setUp(): void
    {
        parent::setUp();
        $this->server = $_SERVER;
        $_SERVER['HTTP_X_LOOPRESS_SKIP_CHILD_THEME'] = '1';

        Functions\when('get_option')->alias(fn(): string => $this->permalinks);
        Functions\when('home_url')->alias(fn(): string => $this->home);
        Functions\when('rest_get_url_prefix')->justReturn('wp-json');
        Functions\when('wp_parse_url')->alias(static fn(string $url, int $part): mixed => parse_url($url, $part));
        Functions\when('get_template_directory')->justReturn('/themes/parent');
    }

    protected function tearDown(): void
    {
        $_SERVER = $this->server;
        $_GET    = [];
        $_POST   = [];
        parent::tearDown();
    }

    private function request(string $uri): bool
    {
        $_SERVER['REQUEST_URI'] = $uri;
        parse_str(explode('?', $uri, 2)[1] ?? '', $query);
        $GLOBALS['_GET'] = $query;

        return (new ChildThemeSkip())->isRequested();
    }

    /** @return array<string, array{string}> */
    public static function rollbackRoutes(): array
    {
        return [
            'child theme'       => ['/loopress/v1/child-theme'],
            'child theme files' => ['/loopress/v1/child-theme/files'],
            'capabilities'      => ['/loopress/v1/capabilities'],
            'snapshots'         => ['/loopress/v1/snapshots'],
            'one snapshot'      => ['/loopress/v1/snapshots/12'],
        ];
    }

    #[DataProvider('rollbackRoutes')]
    public function test_the_rollback_routes_skip_the_child_in_both_url_forms(string $route): void
    {
        $this->assertTrue($this->request("/wp-json{$route}"));
        $this->assertTrue($this->request("/wp-json{$route}?resource=theme-template"));
        $this->assertTrue($this->request("/index.php/wp-json{$route}"));
        $this->assertTrue($this->request("/?rest_route={$route}"));
        $this->assertTrue($this->request('/index.php?rest_route=' . rawurlencode($route)));
    }

    /** @return array<string, array{string}> */
    public static function otherUrls(): array
    {
        return [
            'home'                          => ['/'],
            'REST index'                    => ['/wp-json/'],
            'Loopress index'                => ['/wp-json/loopress/v1'],
            'menus'                         => ['/wp-json/loopress/v1/menus'],
            'menus, parameter'              => ['/?rest_route=/loopress/v1/menus'],
            'core route'                    => ['/wp-json/wp/v2/types'],
            'longer route'                  => ['/wp-json/loopress/v1/child-theme-other'],
            'line break after the route'    => ['/?rest_route=/loopress/v1/child-theme%0A'],
            'route in another parameter'    => ['/?page=/wp-json/loopress/v1/child-theme'],
            'route under a page'            => ['/shop/wp-json/loopress/v1/child-theme'],
            'dot segments'                  => ['/wp-json/loopress/v1/child-theme/../menus'],
            'parameter over an allowed path' => ['/wp-json/loopress/v1/child-theme?rest_route=/loopress/v1/menus'],
            'array parameter'               => ['/wp-json/loopress/v1/child-theme?rest_route[]=/loopress/v1/child-theme'],
        ];
    }

    #[DataProvider('otherUrls')]
    public function test_any_other_url_loads_the_child(string $uri): void
    {
        $this->assertFalse($this->request($uri));
    }

    public function test_a_posted_route_wins_over_the_url(): void
    {
        $_POST = ['rest_route' => '/loopress/v1/menus'];

        $this->assertFalse($this->request('/wp-json/loopress/v1/child-theme'));
    }

    public function test_a_site_in_a_subdirectory(): void
    {
        $this->home = 'https://site.test/blog';

        $this->assertTrue($this->request('/blog/wp-json/loopress/v1/child-theme'));
        $this->assertFalse($this->request('/wp-json/loopress/v1/child-theme'));
    }

    public function test_plain_permalinks_only_serve_the_parameter(): void
    {
        $this->permalinks = '';

        $this->assertFalse($this->request('/wp-json/loopress/v1/child-theme'));
        $this->assertTrue($this->request('/?rest_route=/loopress/v1/child-theme'));
    }

    public function test_without_the_header_the_child_loads(): void
    {
        unset($_SERVER['HTTP_X_LOOPRESS_SKIP_CHILD_THEME']);

        $this->assertFalse($this->request('/wp-json/loopress/v1/child-theme'));
    }

    // wp-login.php?rest_route=... never reaches the REST API, and the child may protect that page.
    public function test_another_entry_point_than_index_php_loads_the_child(): void
    {
        $this->assertTrue($this->request('/wp-login.php?rest_route=/loopress/v1/child-theme'));

        Functions\when('wp_using_themes')->justReturn(false);
        $this->assertSame([], $this->directories());
    }

    public function test_register_points_the_stylesheet_directory_to_the_parent_on_those_routes_only(): void
    {
        Functions\when('wp_using_themes')->justReturn(true);

        $this->request('/wp-json/loopress/v1/menus');
        $this->assertSame([], $this->directories());

        $this->request('/wp-json/loopress/v1/child-theme');
        $this->assertSame(['stylesheet_directory' => '/themes/parent'], $this->directories());
    }

    /** @return array<string, mixed> what register() makes each filter answer */
    private function directories(): array
    {
        $this->answers = [];
        Functions\when('add_filter')->alias(function (string $hook, callable $callback): bool {
            $this->answers[$hook] = $callback();

            return true;
        });
        (new ChildThemeSkip())->register();

        return $this->answers;
    }
}
