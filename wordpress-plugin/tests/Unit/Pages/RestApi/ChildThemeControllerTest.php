<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pages\RestApi;

use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Stubs\UserGlobalStyles;
use Brain\Monkey\Functions;
use Loopress\Pages\RestApi\ChildThemeController;
use Loopress\Shared\OpcacheInvalidator;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\DataProvider;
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
        $this->assertSame('Failed to write the child theme twentytwentyfive-loopress: disk full', self::at($response->get_data(), 'error'));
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
        $response = $this->controller()->get_child_theme();
        $data     = $response->get_data();

        $this->assertSame(200, $response->status);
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

    /** @return array<string, array{bool, string, string}> block theme, stylesheet, start of the error */
    public static function themesWithoutAChild(): array
    {
        return [
            'a classic theme'     => [false, 'twentytwentyfive', 'not a block theme'],
            'another child theme' => [true, 'my-child', 'no grandchild themes'],
        ];
    }

    #[DataProvider('themesWithoutAChild')]
    public function test_reading_the_child_theme_is_refused_like_writing_it(bool $blockTheme, string $stylesheet, string $error): void
    {
        $this->blockTheme = $blockTheme;
        $this->stylesheet = $stylesheet;

        $response = $this->controller()->get_child_theme();

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString($error, self::stringAt($response->get_data(), 'error'));
    }

    public function test_the_size_limits_count_every_file_and_accept_exactly_the_limit(): void
    {
        $limits = ['loopress_max_file_bytes' => 5, 'loopress_max_files_total_bytes' => 8];
        Functions\when('apply_filters')->alias(static function (string $hook, mixed $value) use (&$limits): mixed {
            return $limits[$hook] ?? $value;
        });
        $templates = [['slug' => 'single', 'html' => '12345'], ['slug' => 'archive', 'html' => '678']];

        $this->assertSame(200, $this->put($templates)->status);

        $limits['loopress_max_files_total_bytes'] = 7;
        $response = $this->put($templates);

        $this->assertSame(413, $response->status);
        $this->assertSame(
            'The child theme files total 8 bytes, over the 7 byte limit. Raise the loopress_max_files_total_bytes filter.',
            self::at($response->get_data(), 'error'),
        );
    }

    // Read by WordPress, the CLI's diff and people: the exact files matter, not only their values.
    public function test_generates_theme_json_and_the_manifest(): void
    {
        $this->put(
            [['slug' => 'single', 'html' => 'a'], ['slug' => 'bare', 'html' => 'b', 'title' => 'Bare', 'postTypes' => ['page']]],
            [],
        );

        $this->assertSame(<<<'JSON'
            {
                "$schema": "https://schemas.wp.org/trunk/theme.json",
                "version": 3,
                "customTemplates": [
                    {
                        "name": "page-no-title",
                        "title": "Page No Title"
                    },
                    {
                        "name": "bare",
                        "title": "Bare",
                        "postTypes": [
                            "page"
                        ]
                    }
                ],
                "templateParts": [
                    {
                        "name": "header",
                        "title": "Header",
                        "area": "header"
                    },
                    {
                        "name": "footer-newsletter",
                        "area": "footer"
                    }
                ]
            }

            JSON, $this->child('theme.json'));
        $this->assertSame(sprintf(<<<'JSON'
            {
                "templates": {
                    "single": [],
                    "bare": {
                        "title": "Bare",
                        "postTypes": [
                            "page"
                        ]
                    }
                },
                "parts": {},
                "files": {
                    "style.css": "%s",
                    "templates/bare.html": "%s",
                    "templates/single.html": "%s",
                    "theme.json": "%s"
                }
            }

            JSON, ...array_map(fn(string $file): string => hash('sha256', $this->child($file)), ['style.css', 'templates/bare.html', 'templates/single.html', 'theme.json'])), $this->child(ChildThemeController::MANIFEST));

        $this->put([], [['slug' => 'header', 'html' => 'h', 'area' => 'header']]);

        $manifest = json_decode($this->child(ChildThemeController::MANIFEST), true);
        $this->assertSame([], self::at($manifest, 'templates'));
        $this->assertSame(['header' => ['area' => 'header']], self::at($manifest, 'parts'));
        $this->assertStringContainsString('"templates": {}', $this->child(ChildThemeController::MANIFEST));
    }

    public function test_reports_the_bytes_one_put_takes(): void
    {
        /** @var array{maxFileBytes: int, maxTotalBytes: int} $data */
        $data = $this->controller()->get_child_theme()->get_data();

        $this->assertSame(8 * 1024 * 1024, $data['maxTotalBytes']);
        $this->assertSame(\Loopress\Shared\AbstractFilesDirectory::MAX_FILE_BYTES, $data['maxFileBytes']);
    }

    public function test_reports_the_hash_of_every_asset(): void
    {
        $response = $this->put([], [], ['assets' => [
            ['path' => 'assets/b.png', 'content' => base64_encode('bbb')],
            ['path' => 'assets/a.woff2', 'content' => base64_encode('aaa')],
        ],]);

        $assets = self::at($response->get_data(), 'assets');
        $this->assertInstanceOf(\stdClass::class, $assets);
        $this->assertSame(['assets/a.woff2' => hash('sha256', 'aaa'), 'assets/b.png' => hash('sha256', 'bbb')], get_object_vars($assets));
        // An empty JSON object, not an empty list, or the CLI refuses the answer.
        $this->assertInstanceOf(\stdClass::class, self::at($this->put([])->get_data(), 'assets'));
    }

    public function test_lists_the_unknown_blocks_whatever_their_place(): void
    {
        $response = $this->put([], [], ['blocks' => [
            ['name' => 'core/button', 'css' => '.a{}'],
            ['name' => 'core/unheard-of', 'css' => '.b{}'],
        ],]);

        $this->assertSame(['core/unheard-of'], self::at($response->get_data(), 'unknownBlocks'));
    }

    // False tells the CLI to push again even when no project file changed.
    public function test_says_when_the_generated_files_no_longer_match_the_parent_theme(): void
    {
        $response = $this->put(
            [['slug' => 'bare', 'html' => 'b', 'title' => 'Bare', 'postTypes' => ['page', 'post']], ['slug' => 'single', 'html' => 'a']],
            [['slug' => 'aside', 'html' => 'x'], ['slug' => 'header', 'html' => 'h', 'title' => 'Site header', 'area' => 'header']],
        );
        $this->assertTrue(self::at($response->get_data(), 'generatedCurrent'));

        $parentJson = "{$this->root}/twentytwentyfive/theme.json";
        $before     = (string) file_get_contents($parentJson);
        (new Filesystem())->dumpFile($parentJson, '{"version":3}');
        $this->assertFalse(self::at($this->controller()->get_child_theme()->get_data(), 'generatedCurrent'), 'the parent has other templates');

        (new Filesystem())->dumpFile($parentJson, $before);
        $this->assertTrue(self::at($this->controller()->get_child_theme()->get_data(), 'generatedCurrent'));
        (new Filesystem())->dumpFile("{$this->root}/twentytwentyfive-loopress/style.css", "/*\nTheme Name: Renamed\n*/\n");
        $this->assertFalse(self::at($this->controller()->get_child_theme()->get_data(), 'generatedCurrent'), 'the header is another one');
    }

    public function test_files_left_by_an_interrupted_push_never_go_live(): void
    {
        $filesystem = new Filesystem();
        $filesystem->dumpFile("{$this->root}/.twentytwentyfive-loopress-staging/templates/stale.html", 'stale');
        $filesystem->dumpFile("{$this->root}/.twentytwentyfive-loopress-old/templates/older.html", 'older');

        $response = $this->put([['slug' => 'single', 'html' => 'a']]);

        $this->assertSame(['single'], array_column(self::arrayAt($response->get_data(), 'templates'), 'slug'));
        $this->assertDirectoryDoesNotExist("{$this->root}/.twentytwentyfive-loopress-old");
    }

    public function test_a_push_drops_what_wordpress_and_opcache_remember_of_the_theme(): void
    {
        $this->put([]);
        $live = "{$this->root}/twentytwentyfive-loopress/patterns.php";
        (new Filesystem())->dumpFile($live, '<?php');
        $invalidated = [];
        OpcacheInvalidator::recordWith(static function (string $path) use (&$invalidated): void {
            $invalidated[] = $path;
        });
        $cleaned = 0;
        Functions\when('wp_clean_themes_cache')->alias(static function () use (&$cleaned): void {
            $cleaned++;
        });
        UserGlobalStyles::$cacheCleaned = 0;

        try {
            $this->assertSame(200, $this->put([])->status);
        } finally {
            OpcacheInvalidator::recordWith(null);
        }

        $this->assertSame(1, $cleaned);
        $this->assertSame(1, UserGlobalStyles::$cacheCleaned);
        $this->assertSame([$live], $invalidated);
    }

    public function test_a_template_with_no_post_is_not_a_site_editor_edit(): void
    {
        $this->stylesheet     = 'twentytwentyfive-loopress';
        $this->blockTemplates = [
            'wp_template'      => [(object) ['slug' => 'index', 'wp_id' => 0], (object) ['slug' => 'single', 'wp_id' => 1]],
            'wp_template_part' => [],
        ];

        $this->assertSame(['templates/single'], self::at($this->controller()->get_child_theme()->get_data(), 'customized'));
    }

    private function dumpInChild(string $file, string $content): void
    {
        (new Filesystem())->dumpFile("{$this->root}/twentytwentyfive-loopress/{$file}", $content);
    }

    /** @return array<string, string> status by path, as reported */
    private function outsideChanges(): array
    {
        $statuses = [];
        foreach (self::arrayAt($this->controller()->get_child_theme()->get_data(), 'outsideChanges') as $change) {
            $statuses[self::stringAt($change, 'path')] = self::stringAt($change, 'status');
        }

        return $statuses;
    }

    /** @return array<array-key, mixed> the `files` a push reads before it writes */
    private function readHashes(): array
    {
        return (array) self::at($this->controller()->get_child_theme()->get_data(), 'files');
    }

    public function test_reports_every_file_changed_on_the_server_since_the_last_push(): void
    {
        $response = $this->put([['slug' => 'single', 'html' => 'a'], ['slug' => 'page', 'html' => 'b']], [], ['style' => '.a{}']);
        $this->assertSame([], self::at($response->get_data(), 'outsideChanges'));
        $this->assertTrue(self::at($response->get_data(), 'recorded'));
        $this->assertSame([], self::at($response->get_data(), 'warnings'));

        $this->dumpInChild('functions.php', '<?php');
        $this->dumpInChild('inc/.hidden.php', '<?php');
        $this->dumpInChild('templates/single.html', 'edited');
        // An FTP upload that keeps an old date: only the content tells.
        touch("{$this->root}/twentytwentyfive-loopress/templates/single.html", 1000);
        (new Filesystem())->remove("{$this->root}/twentytwentyfive-loopress/templates/page.html");

        $this->assertSame([
            'functions.php'         => 'added',
            'inc/.hidden.php'       => 'added',
            'templates/single.html' => 'edited',
            'templates/page.html'   => 'deleted',
        ], $this->outsideChanges());
        $this->assertSame(hash('sha256', '<?php'), $this->readHashes()['inc/.hidden.php'] ?? null);
    }

    public function test_a_child_written_before_hashes_were_recorded_reports_only_what_loopress_cannot_have_written(): void
    {
        $this->put(
            [['slug' => 'single', 'html' => 'a']],
            [['slug' => 'header', 'html' => 'h']],
            ['blocks' => [['name' => 'core/button', 'css' => '.a{}']], 'assets' => [['path' => 'assets/a.png', 'content' => base64_encode('a')]]],
        );
        $manifest = json_decode($this->child(ChildThemeController::MANIFEST), true);
        $this->assertIsArray($manifest);
        unset($manifest['files']);
        $this->dumpInChild(ChildThemeController::MANIFEST, (string) json_encode($manifest));

        $this->assertSame([], $this->outsideChanges());
        $this->assertFalse(self::at($this->controller()->get_child_theme()->get_data(), 'recorded'));

        foreach (['functions.php', 'assets/a.php', 'blocks/core/button.php', 'templates/hand-made.html'] as $file) {
            $this->dumpInChild($file, 'x');
        }
        $this->assertSame(
            ['assets/a.php' => 'added', 'blocks/core/button.php' => 'added', 'functions.php' => 'added', 'templates/hand-made.html' => 'added'],
            $this->outsideChanges(),
        );

        (new Filesystem())->remove("{$this->root}/twentytwentyfive-loopress/" . ChildThemeController::MANIFEST);
        $this->assertArrayHasKey('style.css', $this->outsideChanges(), 'no manifest: a folder Loopress did not write');
    }

    public function test_refuses_to_replace_files_that_changed_since_the_push_read_them(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a']]);
        $expected = $this->readHashes();
        $this->dumpInChild('functions.php', '<?php // added meanwhile');
        $this->dumpInChild('templates/single.html', 'edited meanwhile');

        $response = $this->put([['slug' => 'single', 'html' => 'b']], [], ['expectedFiles' => $expected]);

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString('functions.php, templates/single.html', self::stringAt($response->get_data(), 'error'));
        $this->assertSame('<?php // added meanwhile', $this->child('functions.php'));
        $this->assertSame('edited meanwhile', $this->child('templates/single.html'));
        $this->assertEmpty(glob("{$this->root}/.*-staging"));

        $this->assertSame(200, $this->put([['slug' => 'single', 'html' => 'b']], [], ['expectedFiles' => $this->readHashes()])->status);
        $this->assertFileDoesNotExist("{$this->root}/twentytwentyfive-loopress/functions.php");
    }

    // The CLI read the files, then someone uploads one while the plugin already builds the new child.
    public function test_checks_the_files_again_right_before_the_swap(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a']]);
        $expected = $this->readHashes();
        $upload   = new class("{$this->root}/twentytwentyfive-loopress/functions.php") extends Filesystem {
            public function __construct(private readonly string $uploaded) {}

            public function dumpFile(string $filename, $content): void
            {
                parent::dumpFile($filename, $content);
                file_put_contents($this->uploaded, 'uploaded');
            }
        };

        $response = (new ChildThemeController($this->root, $upload))->put_child_theme(
            RestRequest::with(['templates' => [['slug' => 'single', 'html' => 'b']], 'parts' => [], 'expectedFiles' => $expected]),
        );

        $this->assertSame(409, $response->status);
        $this->assertSame('uploaded', $this->child('functions.php'));
        $this->assertSame('a', $this->child('templates/single.html'));
    }

    public function test_an_old_folder_that_cannot_be_deleted_is_a_warning_and_the_next_push_removes_it(): void
    {
        $this->put([['slug' => 'single', 'html' => 'v1']]);
        $stuck = new class() extends Filesystem {
            /** @param string|iterable<mixed> $files */
            public function remove(string|iterable $files): void
            {
                if (is_string($files) && str_contains($files, '-old') && is_dir($files)) {
                    throw new \Symfony\Component\Filesystem\Exception\IOException('Permission denied');
                }
                parent::remove($files);
            }
        };
        $push = fn(string $html): \WP_REST_Response => (new ChildThemeController($this->root, $stuck))
            ->put_child_theme(RestRequest::with(['templates' => [['slug' => 'single', 'html' => $html]], 'parts' => []]));

        $response = $push('v2');

        $this->assertSame(200, $response->status);
        $this->assertSame('v2', $this->child('templates/single.html'));
        $this->assertStringContainsString('Permission denied. It stays in the themes folder as .twentytwentyfive-loopress-old', self::stringAt($response->get_data(), 'warnings', 0));

        // Still stuck: it does not block the next push either.
        $this->assertSame(200, $push('v3')->status);
        $this->assertSame('v3', $this->child('templates/single.html'));
        $this->assertCount(2, (array) glob("{$this->root}/.*-old*"));

        $this->assertSame([], self::at($this->put([['slug' => 'single', 'html' => 'v4']])->get_data(), 'warnings'));
        $this->assertEmpty(glob("{$this->root}/.*-old*"));
    }

    public function test_refuses_to_replace_a_file_it_cannot_read(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a']]);
        chmod("{$this->root}/twentytwentyfive-loopress/templates/single.html", 0);
        if (is_readable("{$this->root}/twentytwentyfive-loopress/templates/single.html")) {
            $this->markTestSkipped('This user reads any file.');
        }

        // The same marker on both sides says nothing of the content.
        $response = $this->put([['slug' => 'single', 'html' => '']], [], ['expectedFiles' => $this->readHashes()]);

        $this->assertSame(409, $response->status);
        chmod("{$this->root}/twentytwentyfive-loopress/templates/single.html", 0o644);
        $this->assertSame('a', $this->child('templates/single.html'));
    }

    public function test_keeps_a_folder_that_only_shares_the_prefix_of_the_old_one(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a']]);
        foreach (['-old-backup', '-older', '-old-0a1b2c3d'] as $suffix) {
            mkdir("{$this->root}/.twentytwentyfive-loopress{$suffix}");
        }

        $this->put([['slug' => 'single', 'html' => 'b']]);

        $this->assertDirectoryExists("{$this->root}/.twentytwentyfive-loopress-old-backup");
        $this->assertDirectoryExists("{$this->root}/.twentytwentyfive-loopress-older");
        $this->assertDirectoryDoesNotExist("{$this->root}/.twentytwentyfive-loopress-old-0a1b2c3d");
    }

    public function test_does_not_give_a_file_whose_name_a_rollback_could_not_write_back(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a']]);
        $this->dumpInChild('notes\\draft.txt', 'by hand');

        $this->assertSame([], self::arrayAt($this->controller()->get_child_theme_files()->get_data(), 'files'));
    }

    public function test_gives_the_changed_files_and_a_rollback_puts_them_back_without_owning_them(): void
    {
        $this->put([['slug' => 'single', 'html' => 'a']]);
        $this->dumpInChild('inc/a.php', "<?php\n\xff");
        $this->dumpInChild('templates/single.html', 'edited');
        symlink("{$this->root}/twentytwentyfive", "{$this->root}/twentytwentyfive-loopress/link");

        $files = self::arrayAt($this->controller()->get_child_theme_files()->get_data(), 'files');
        // A link has no content to give: the push refuses to replace what is missing here.
        $this->assertSame([
            ['path' => 'inc/a.php', 'content' => base64_encode("<?php\n\xff")],
            ['path' => 'templates/single.html', 'content' => base64_encode('edited')],
        ], $files);

        $this->put([['slug' => 'single', 'html' => 'b']]);
        $this->assertSame([], $this->outsideChanges());

        $this->assertSame(200, $this->put([['slug' => 'single', 'html' => 'edited']], [], ['restoredFiles' => $files])->status);
        $this->assertSame("<?php\n\xff", $this->child('inc/a.php'));
        $this->assertSame('edited', $this->child('templates/single.html'));
        $this->assertSame(['inc/a.php' => 'added', 'templates/single.html' => 'edited'], $this->outsideChanges());

        $response = $this->put([], [], ['restoredFiles' => [['path' => 'a.php', 'content' => '!!']]]);
        $this->assertSame(400, $response->status);
    }

    public function test_leaves_out_a_changed_file_over_the_limits(): void
    {
        $this->put([]);
        $this->dumpInChild('a.php', '1234');
        $this->dumpInChild('b.php', '12345');
        $this->dumpInChild('c.php', '123');
        $this->dumpInChild('d.php', '1');
        Functions\when('apply_filters')->alias(static fn(string $hook, mixed $value): mixed => ['loopress_max_file_bytes' => 4, 'loopress_max_files_total_bytes' => 6][$hook] ?? $value);

        $files = self::arrayAt($this->controller()->get_child_theme_files()->get_data(), 'files');

        $this->assertSame(['a.php', 'd.php'], array_column($files, 'path'));
    }

    #[DataProvider('themesWithoutAChild')]
    public function test_the_changed_files_are_refused_like_the_child_theme(bool $blockTheme, string $stylesheet, string $error): void
    {
        $this->blockTheme = $blockTheme;
        $this->stylesheet = $stylesheet;

        $response = $this->controller()->get_child_theme_files();

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString($error, self::stringAt($response->get_data(), 'error'));
    }

    public function test_a_restored_path_stays_inside_the_child(): void
    {
        $pattern = '#' . ChildThemeController::FILE_PATH_PATTERN . '#u';
        foreach (['functions.php', 'inc/a.php', '.htaccess', 'a b/..c.php', 'loopress-manifest.json.bak'] as $path) {
            $this->assertSame(1, preg_match($pattern, $path), $path);
        }
        foreach (['', '/etc/passwd', '../x.php', 'a/../x.php', 'a/..', '.', './a', 'a//b', 'a/', 'a\\b.php', "a.php\n", "a\0.php", ChildThemeController::MANIFEST] as $path) {
            $this->assertSame(0, preg_match($pattern, $path), $path);
        }
    }
}
