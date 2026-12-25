<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pages\RestApi;

use Loopress\Tests\Stubs\RestRequest;
use Brain\Monkey\Functions;
use Loopress\Pages\RestApi\ChildThemeController;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Symfony\Component\Filesystem\Filesystem;
use Loopress\Tests\Unit\DigsIntoArrays;

class ChildThemeControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private string $root;
    private string $stylesheet = 'twentytwentyfive';
    private string $template   = 'twentytwentyfive';
    private bool $blockTheme   = true;

    /** @var array<string, array<int, object>> */
    private array $blockTemplates = ['wp_template' => [], 'wp_template_part' => []];

    protected function setUp(): void
    {
        parent::setUp();

        $this->root = sys_get_temp_dir() . '/lps-child-theme-' . uniqid();
        (new Filesystem())->dumpFile("{$this->root}/twentytwentyfive/theme.json", (string) json_encode([
            'version'         => 3,
            'customTemplates' => [['name' => 'page-no-title', 'title' => 'Page No Title']],
            'templateParts'   => [['name' => 'header', 'title' => 'Header', 'area' => 'header'], ['name' => 'footer-newsletter', 'area' => 'footer']],
        ]));

        Functions\when('wp_is_block_theme')->alias(fn(): bool => $this->blockTheme);
        Functions\when('get_stylesheet')->alias(fn(): string => $this->stylesheet);
        Functions\when('get_template')->alias(fn(): string => $this->template);
        Functions\when('wp_get_theme')->justReturn(new class() {
            public function get(string $header): string
            {
                return $header === 'Name' ? 'Twenty Twenty-Five' : '';
            }
        });
        Functions\when('wp_json_encode')->alias(fn(mixed $data, int $flags = 0): string|false => json_encode($data, $flags));
        Functions\when('wp_clean_themes_cache')->justReturn(null);
        \WP_Block_Type_Registry::$registered = ['core/button', 'core/quote'];
        Functions\when('get_block_templates')->alias(fn(array $query, string $type): array => $this->blockTemplates[$type]);
    }

    protected function tearDown(): void
    {
        (new Filesystem())->remove($this->root);
        parent::tearDown();
    }

    private function controller(): ChildThemeController
    {
        return new ChildThemeController($this->root);
    }

    /**
     * @param array<int, array<string, mixed>> $templates
     * @param array<int, array<string, mixed>> $parts
     * @param array<string, mixed> $css style, blocks and assets, all optional like in the route
     */
    private function put(array $templates, array $parts = [], array $css = []): \WP_REST_Response
    {
        return $this->controller()->put_child_theme(RestRequest::with(['templates' => $templates, 'parts' => $parts] + $css));
    }

    private function child(string $file): string
    {
        return (string) file_get_contents("{$this->root}/twentytwentyfive-loopress/{$file}");
    }

    public function test_writes_a_child_theme_of_the_active_block_theme(): void
    {
        $response = $this->put(
            [['slug' => 'single', 'html' => '<!-- wp:post-content /-->'], ['slug' => 'bare-landing', 'html' => 'bare', 'title' => 'Bare landing', 'postTypes' => ['page']]],
            [['slug' => 'header', 'html' => 'head', 'title' => 'Header', 'area' => 'header']]
        );

        $this->assertSame(200, $response->status);
        $this->assertStringContainsString("Theme Name: Twenty Twenty-Five Loopress\nTemplate: twentytwentyfive\n", $this->child('style.css'));
        $this->assertSame('<!-- wp:post-content /-->', $this->child('templates/single.html'));
        $this->assertSame('head', $this->child('parts/header.html'));

        $data = $response->get_data();
        $this->assertSame('twentytwentyfive-loopress', self::at($data, 'stylesheet'));
        $this->assertTrue(self::at($data, 'exists'));
        $this->assertFalse(self::at($data, 'active'));
        $this->assertSame([
            ['slug' => 'bare-landing', 'html' => 'bare', 'title' => 'Bare landing', 'postTypes' => ['page']],
            ['slug' => 'single', 'html' => '<!-- wp:post-content /-->'],
        ], self::at($data, 'templates'));
        $this->assertSame([['slug' => 'header', 'html' => 'head', 'title' => 'Header', 'area' => 'header']], self::at($data, 'parts'));
    }

    public function test_summary_reports_the_child_for_capabilities(): void
    {
        $this->assertSame(['stylesheet' => 'twentytwentyfive-loopress', 'exists' => false, 'active' => false], $this->controller()->summary());

        $this->put([]);
        $this->stylesheet = 'twentytwentyfive-loopress';
        $this->assertSame(['stylesheet' => 'twentytwentyfive-loopress', 'exists' => true, 'active' => true], $this->controller()->summary());

        $this->blockTheme = false;
        $this->assertNull($this->controller()->summary());
    }

    public function test_theme_json_keeps_the_parent_entries_and_ours_win_on_the_same_name(): void
    {
        $this->put(
            [['slug' => 'bare-landing', 'html' => 'x', 'title' => 'Bare landing'], ['slug' => 'single', 'html' => 'x']],
            [['slug' => 'header', 'html' => 'x', 'title' => 'Site header', 'area' => 'header']]
        );

        $json = json_decode($this->child('theme.json'), true);
        $this->assertSame(3, self::at($json, 'version'));
        $this->assertSame([['name' => 'page-no-title', 'title' => 'Page No Title'], ['name' => 'bare-landing', 'title' => 'Bare landing']], self::at($json, 'customTemplates'));
        $this->assertSame([
            ['name' => 'footer-newsletter', 'area' => 'footer'],
            ['name' => 'header', 'title' => 'Site header', 'area' => 'header'],
        ], self::at($json, 'templateParts'));
    }

    public function test_a_push_mirrors_the_repository_and_removes_files_gone_from_it(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a'], ['slug' => 'archive', 'html' => 'b']]);
        $this->put([['slug' => 'single', 'html' => 'a2']]);

        $this->assertSame('a2', $this->child('templates/single.html'));
        $this->assertFileDoesNotExist("{$this->root}/twentytwentyfive-loopress/templates/archive.html");
        $this->assertEmpty(glob("{$this->root}/.*-staging"));
        $this->assertEmpty(glob("{$this->root}/.*-old"));
    }

    public function test_an_active_child_is_rewritten_for_its_parent_and_reports_site_editor_edits(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a']]);
        $this->stylesheet     = 'twentytwentyfive-loopress';
        $this->blockTemplates = [
            'wp_template'      => [(object) ['slug' => 'single', 'wp_id' => 12], (object) ['slug' => 'index', 'wp_id' => null]],
            'wp_template_part' => [(object) ['slug' => 'header', 'wp_id' => 13]],
        ];

        $data = $this->controller()->get_child_theme()->get_data();

        $this->assertSame('twentytwentyfive', self::at($data, 'parent'));
        $this->assertTrue(self::at($data, 'active'));
        $this->assertSame(['parts/header', 'templates/single'], self::at($data, 'customized'));
    }

    public function test_puts_the_previous_child_back_when_the_swap_fails(): void
    {
        $this->put([['slug' => 'single', 'html' => 'before']]);
        $failingSwap = new class() extends Filesystem {
            public function rename(string $origin, string $target, bool $overwrite = false): void
            {
                // The staging directory itself, not the files written into it before the swap.
                if (str_ends_with($origin, '-staging')) {
                    throw new \Symfony\Component\Filesystem\Exception\IOException('disk full');
                }
                parent::rename($origin, $target, $overwrite);
            }
        };

        $response = (new ChildThemeController($this->root, $failingSwap))
            ->put_child_theme(RestRequest::with(['templates' => [['slug' => 'single', 'html' => 'after']], 'parts' => []]));

        $this->assertSame(500, $response->status);
        $this->assertStringContainsString('disk full', self::stringAt($response->get_data(), 'error'));
        $this->assertSame('before', $this->child('templates/single.html'));
    }

    public function test_writes_the_bundled_css_under_the_style_header_and_reports_unknown_blocks(): void
    {
        $response = $this->put([], [], [
            'style'  => '.c-card{padding:1rem}',
            'blocks' => [['name' => 'core/button', 'css' => '.a{}'], ['name' => 'core/buton', 'css' => '.b{}']],
            'assets' => [['path' => 'assets/inter-AB12.woff2', 'content' => base64_encode("\0\1\2")]],
        ]);

        $this->assertSame(200, $response->status);
        $this->assertMatchesRegularExpression("/^\\/\\*\nTheme Name: Twenty Twenty-Five Loopress\n[\\s\\S]*\\*\\/\n\\.c-card\\{padding:1rem\\}$/", $this->child('style.css'));
        $this->assertSame('.a{}', $this->child('blocks/core/button.css'));
        $this->assertSame("\0\1\2", $this->child('assets/inter-AB12.woff2'));
        $this->assertSame(['core/buton'], self::at($response->get_data(), 'unknownBlocks'));
        // Hashed as sent, without the header, for the CLI's dry run to compare.
        $this->assertEquals((object) [
            'style.css'              => hash('sha256', '.c-card{padding:1rem}'),
            'blocks/core/button.css' => hash('sha256', '.a{}'),
            'blocks/core/buton.css'  => hash('sha256', '.b{}'),
        ], self::at($response->get_data(), 'css'));

        // A push without CSS, from an older CLI or a project without theme/css, removes it.
        $this->put([['slug' => 'single', 'html' => 'a']]);

        $this->assertFileDoesNotExist("{$this->root}/twentytwentyfive-loopress/blocks/core/button.css");
        $this->assertStringEndsWith("*/\n", $this->child('style.css'));
        $this->assertEquals((object) [], self::at($this->controller()->get_child_theme()->get_data(), 'css'));
    }

    public function test_refuses_an_asset_that_is_not_base64_without_writing(): void
    {
        $response = $this->put([], [], ['assets' => [['path' => 'assets/a.png', 'content' => '!!']]]);

        $this->assertSame(400, $response->status);
        $this->assertDirectoryDoesNotExist("{$this->root}/twentytwentyfive-loopress");
    }

    public function test_css_paths_stay_inside_their_folder_and_assets_are_never_code(): void
    {
        $args = null;
        Functions\when('register_rest_route')->alias(
            static function (string $restNamespace, string $route, array $routeArgs) use (&$args): bool {
                $args = $routeArgs;

                return true;
            },
        );
        $this->controller()->register_routes();

        $block = self::stringAt($args, 1, 'args', 'blocks', 'items', 'properties', 'name', 'pattern');
        $asset = self::stringAt($args, 1, 'args', 'assets', 'items', 'properties', 'path', 'pattern');

        foreach (['core/button', 'woocommerce/product-price', 'acme/hero-2'] as $name) {
            $this->assertSame(1, preg_match("#{$block}#", $name), $name);
        }
        foreach (['button', '../core/button', 'core/../x', 'Core/Button', 'core/button/x', 'core/', "core/button\n"] as $name) {
            $this->assertSame(0, preg_match("#{$block}#", $name), $name);
        }
        foreach (['assets/inter-AB12.woff2', 'assets/hero.v2-X1.jpg'] as $path) {
            $this->assertSame(1, preg_match("#{$asset}#", $path), $path);
        }
        foreach (['assets/../functions.php', 'assets/x.php', 'assets/..woff2', 'assets/a/b.png', 'style.css', 'assets/x.js', "assets/a.png\n"] as $path) {
            $this->assertSame(0, preg_match("#{$asset}#", $path), $path);
        }
    }

    public function test_refuses_a_classic_theme(): void
    {
        $this->blockTheme = false;

        $response = $this->put([['slug' => 'single', 'html' => 'a']]);

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString('not a block theme', self::stringAt($response->get_data(), 'error'));
        $this->assertDirectoryDoesNotExist("{$this->root}/twentytwentyfive-loopress");
    }

    public function test_refuses_when_another_child_theme_is_active(): void
    {
        $this->stylesheet = 'my-child';

        $response = $this->put([['slug' => 'single', 'html' => 'a']]);

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString('no grandchild themes', self::stringAt($response->get_data(), 'error'));
    }

    public function test_refuses_markup_over_the_size_limit_without_writing(): void
    {
        Functions\when('apply_filters')->alias(fn(string $hook, mixed $value): mixed => $hook === 'loopress_max_file_bytes' ? 4 : $value);

        $response = $this->put([['slug' => 'single', 'html' => '12345']]);

        $this->assertSame(413, $response->status);
        $this->assertDirectoryDoesNotExist("{$this->root}/twentytwentyfive-loopress");
    }

    public function test_describes_a_child_that_does_not_exist_yet(): void
    {
        $data = $this->controller()->get_child_theme()->get_data();

        $this->assertFalse(self::at($data, 'exists'));
        $this->assertSame([], self::at($data, 'templates'));
        $this->assertSame([], self::at($data, 'parts'));
    }

    public function test_slug_pattern_accepts_post_type_and_taxonomy_slugs(): void
    {
        $pattern = null;
        Functions\when('register_rest_route')->alias(
            static function (string $restNamespace, string $route, array $args) use (&$pattern): bool {
                $pattern = $args;

                return true;
            },
        );

        $this->controller()->register_routes();
        $pattern = self::stringAt($pattern, 1, 'args', 'templates', 'items', 'properties', 'slug', 'pattern');

        foreach (['single', 'taxonomy-download_tag', 'single-my_type', 'archive-download'] as $slug) {
            $this->assertSame(1, preg_match("/{$pattern}/", $slug), $slug);
        }
        foreach (['Single', 'my page', '../single', 'single.html', '', "single\n"] as $slug) {
            $this->assertSame(0, preg_match("/{$pattern}/", $slug), $slug);
        }
    }
}
