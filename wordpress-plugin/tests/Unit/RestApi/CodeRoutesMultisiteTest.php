<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\RestApi;

use Brain\Monkey;
use Brain\Monkey\Functions;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Api\RestApi\ApiFilesController;
use Loopress\Api\RestApi\ApiNamespaceController;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Apps\Infrastructure\AppStore;
use Loopress\Apps\RestApi\AppsController;
use Loopress\Apps\Service\AppsDiagnostics;
use Loopress\Blocks\RestApi\BlockFilesController;
use Loopress\Dependencies\RestApi\ComposerController;
use Loopress\Dependencies\Service\ComposerService;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Hooks\RestApi\HookFilesController;
use Loopress\Pages\RestApi\ChildThemeController;
use Loopress\Snippets\RestApi\SnippetController;
use Loopress\Snippets\Service\SnippetService;
use Loopress\Tests\Unit\CapturesRoutes;
use Loopress\Themes\RestApi\ThemeController;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use WP_Error;

// Every route that writes code or files outside the database (or switches the theme) needs a
// super admin on a multisite network, and only the usual capability on a single site. The
// routes that only read keep the usual capability on both.
class CodeRoutesMultisiteTest extends TestCase
{
    use CapturesRoutes;

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
        $this->captureRoutes();
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_get_environment_type')->justReturn('local');
    }

    protected function tearDown(): void
    {
        Monkey\tearDown();
        parent::tearDown();
    }

    /** @return array<string, array{string, list<string>, list<string>}> controller, code routes, read routes */
    public static function controllers(): array
    {
        return [
            'hook files'     => [
                'hook files',
                ['PUT /hook-files', 'DELETE /hook-files', 'POST /hook-files/batch'],
                ['GET /hook-files'],
            ],
            'api files'      => [
                'api files',
                ['PUT /api-files', 'DELETE /api-files', 'POST /api-files/batch'],
                ['GET /api-files'],
            ],
            'api namespace'  => [
                'api namespace',
                ['PUT /api-namespace'],
                ['GET /api-namespace'],
            ],
            'block files'    => [
                'block files',
                ['PUT /block-files', 'DELETE /block-files'],
                ['GET /block-files'],
            ],
            'apps'           => [
                'apps',
                ['PUT /apps/(?P<name>[a-z0-9][a-z0-9-]*)/assets', 'POST /apps/(?P<name>[a-z0-9][a-z0-9-]*)/commit', 'DELETE /apps/(?P<name>[a-z0-9][a-z0-9-]*)'],
                ['GET /apps', 'GET /apps/diagnostics'],
            ],
            'composer'       => [
                'composer',
                ['POST /composer/sync', 'POST /composer/require', 'POST /composer/remove', 'POST /composer/repair', 'POST /composer/fix-platform'],
                ['GET /composer/installed', 'GET /composer/json'],
            ],
            'snippets'       => [
                'snippets',
                ['POST /snippets', 'PUT /snippets/(?P<id>\d+)', 'DELETE /snippets/(?P<id>\d+)'],
                ['GET /snippets', 'GET /snippets/(?P<id>\d+)'],
            ],
            'child theme'    => [
                'child theme',
                ['PUT /child-theme'],
                ['GET /child-theme'],
            ],
            'theme activate' => [
                'theme activate',
                ['POST /theme/activate'],
                [],
            ],
        ];
    }

    /**
     * @param list<string> $codeRoutes
     * @param list<string> $readRoutes
     */
    #[DataProvider('controllers')]
    public function test_code_routes_need_a_super_admin_on_multisite(string $controller, array $codeRoutes, array $readRoutes): void
    {
        $this->register($controller);
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('is_multisite')->justReturn(true);
        Functions\when('is_super_admin')->justReturn(false);

        foreach ($codeRoutes as $route) {
            $result = $this->check($route);
            $this->assertInstanceOf(WP_Error::class, $result, $route);
            $this->assertSame('loopress_multisite_super_admin_required', $result->get_error_code(), $route);
        }
        foreach ($readRoutes as $route) {
            $this->assertTrue($this->check($route), "{$route} only reads, a site administrator keeps it");
        }

        Functions\when('is_super_admin')->justReturn(true);
        foreach ($codeRoutes as $route) {
            $this->assertTrue($this->check($route), "{$route} must allow a super admin");
        }
    }

    /**
     * @param list<string> $codeRoutes
     * @param list<string> $readRoutes
     */
    #[DataProvider('controllers')]
    public function test_single_site_keeps_the_usual_capability(string $controller, array $codeRoutes, array $readRoutes): void
    {
        $this->register($controller);
        Functions\when('is_multisite')->justReturn(false);
        Functions\expect('is_super_admin')->never();

        foreach ([...$codeRoutes, ...$readRoutes] as $route) {
            Functions\when('current_user_can')->justReturn(true);
            $this->assertTrue($this->check($route), $route);
            Functions\when('current_user_can')->justReturn(false);
            $this->assertFalse($this->check($route), $route);
        }
    }

    private function register(string $name): void
    {
        $controller = match ($name) {
            'hook files'     => new HookFilesController($this->createStub(HooksDirectory::class)),
            'api files'      => new ApiFilesController($this->createStub(ApiDirectory::class)),
            'api namespace'  => new ApiNamespaceController(),
            'block files'    => (new \ReflectionClass(BlockFilesController::class))->newInstanceWithoutConstructor(),
            'apps'           => new AppsController($this->createStub(AppsDirectory::class), $this->createStub(AppStore::class), $this->createStub(AppsDiagnostics::class)),
            'composer'       => new ComposerController($this->createStub(ComposerService::class)),
            'snippets'       => new SnippetController($this->createStub(SnippetService::class)),
            'child theme'    => new ChildThemeController('/tmp/loopress-unused-theme-root'),
            'theme activate' => new ThemeController(),
            default          => throw new \LogicException('Unknown controller ' . $name),
        };
        $controller->register_routes();
    }

    private function check(string $methodAndRoute): mixed
    {
        [$method, $route] = explode(' ', $methodAndRoute, 2);
        $callback = $this->handler($route, $method)['permission_callback'] ?? null;
        $this->assertIsCallable($callback);

        return $callback();
    }
}
