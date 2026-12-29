<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pages\Frontend;

use Brain\Monkey\Actions;
use Brain\Monkey\Functions;
use Loopress\Pages\Frontend\ChildThemeStyles;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Symfony\Component\Filesystem\Filesystem;

class ChildThemeStylesTest extends BrainMonkeyTestCase
{
    private string $dir;
    private string $stylesheet = 'twentytwentyfive-loopress';

    protected function setUp(): void
    {
        parent::setUp();

        $this->dir = sys_get_temp_dir() . '/lps-child-styles-' . uniqid();
        $filesystem = new Filesystem();
        $filesystem->dumpFile("{$this->dir}/style.css", '/* header */');
        $filesystem->dumpFile("{$this->dir}/blocks/core/button.css", '.a{}');
        $filesystem->dumpFile("{$this->dir}/blocks/woocommerce/product-price.css", '.b{}');

        Functions\when('get_stylesheet')->alias(fn(): string => $this->stylesheet);
        Functions\when('get_template')->justReturn('twentytwentyfive');
        Functions\when('get_stylesheet_directory')->alias(fn(): string => $this->dir);
        Functions\when('get_stylesheet_directory_uri')->justReturn('https://site.test/wp-content/themes/twentytwentyfive-loopress');
        Functions\when('get_stylesheet_uri')->justReturn('https://site.test/wp-content/themes/twentytwentyfive-loopress/style.css');
    }

    protected function tearDown(): void
    {
        (new Filesystem())->remove($this->dir);
        parent::tearDown();
    }

    public function test_enqueues_style_css_inlinable_and_versioned_by_mtime(): void
    {
        $path = "{$this->dir}/style.css";
        Functions\when('wp_styles')->justReturn((object) ['queue' => [], 'registered' => []]);
        Functions\expect('wp_enqueue_style')->once()->with(ChildThemeStyles::HANDLE, 'https://site.test/wp-content/themes/twentytwentyfive-loopress/style.css', [], (string) filemtime($path));
        Functions\expect('wp_style_add_data')->once()->with(ChildThemeStyles::HANDLE, 'path', $path);

        (new ChildThemeStyles())->enqueueStyle();
        $this->addToAssertionCount(1);
    }

    public function test_a_parent_handle_loading_the_same_file_no_longer_loads_it(): void
    {
        $same = new class() {
            public string|false $src = 'https://site.test/wp-content/themes/twentytwentyfive-loopress/style.css';
        };
        $other = new class() {
            public string|false $src = 'https://site.test/wp-content/themes/twentytwentyfive/style.css';
        };
        Functions\when('wp_styles')->justReturn((object) ['queue' => ['parent-main', 'parent-other'], 'registered' => ['parent-main' => $same, 'parent-other' => $other]]);
        Functions\when('wp_enqueue_style')->justReturn(null);
        Functions\when('wp_style_add_data')->justReturn(true);

        (new ChildThemeStyles())->enqueueStyle();

        $this->assertFalse($same->src);
        $this->assertSame('https://site.test/wp-content/themes/twentytwentyfive/style.css', $other->src);
    }

    public function test_a_parent_handle_only_reached_as_a_dependency_no_longer_loads_the_file(): void
    {
        $style = $this->parentStyle();
        Functions\when('wp_styles')->justReturn((object) ['queue' => ['parent-dep'], 'registered' => ['parent-main' => $style]]);
        Functions\when('wp_enqueue_style')->justReturn(null);
        Functions\when('wp_style_add_data')->justReturn(true);

        (new ChildThemeStyles())->enqueueStyle();

        $this->assertFalse($style->src);
    }

    public function test_a_right_to_left_site_loads_the_parent_handle_rtl_sheets_after_style_css(): void
    {
        (new Filesystem())->dumpFile("{$this->dir}/style-rtl.css", '.r{}');
        $own = $this->parentStyle('https://site.test/wp-content/themes/twentytwentyfive/rtl.css');
        $replace = $this->parentStyle('replace');
        $calls = $this->enqueueRightToLeft(['parent-own' => $own, 'parent-replace' => $replace]);

        $this->assertSame([
            ChildThemeStyles::HANDLE => 'https://site.test/wp-content/themes/twentytwentyfive-loopress/style.css',
            ChildThemeStyles::HANDLE . '-rtl-1' => 'https://site.test/wp-content/themes/twentytwentyfive/rtl.css',
            ChildThemeStyles::HANDLE . '-rtl-2' => 'https://site.test/wp-content/themes/twentytwentyfive-loopress/style-rtl.css',
        ], $calls);
        $this->assertFalse($own->src);
        $this->assertSame([], $own->extra);
    }

    public function test_the_rtl_sheet_of_a_renamed_stylesheet_follows_its_name(): void
    {
        $uri = 'https://site.test/wp-content/themes/twentytwentyfive-loopress/main.css';
        Functions\when('get_stylesheet_uri')->justReturn($uri);
        (new Filesystem())->dumpFile("{$this->dir}/main-rtl.css", '.r{}');
        $style = $this->parentStyle('replace');
        $style->src = $uri;

        $calls = $this->enqueueRightToLeft(['parent-main' => $style]);

        $this->assertSame('https://site.test/wp-content/themes/twentytwentyfive-loopress/main-rtl.css', $calls[ChildThemeStyles::HANDLE . '-rtl-1']);
    }

    public function test_no_rtl_sheet_is_added_when_the_child_has_none(): void
    {
        $calls = $this->enqueueRightToLeft(['parent-main' => $this->parentStyle('replace')]);

        $this->assertSame([ChildThemeStyles::HANDLE], array_keys($calls));
    }

    public function test_runs_after_the_parent_theme(): void
    {
        Actions\expectAdded('wp_enqueue_scripts')->once()->with(\Mockery::type('array'), ChildThemeStyles::PRIORITY);
        Actions\expectAdded('after_setup_theme')->once()->with(\Mockery::type('array'), ChildThemeStyles::PRIORITY);

        (new ChildThemeStyles())->register();
        $this->addToAssertionCount(1);
    }

    public function test_enqueues_one_block_style_per_file(): void
    {
        $calls = [];
        Functions\when('wp_enqueue_block_style')->alias(static function (string $name, array $args) use (&$calls): void {
            $calls[$name] = $args;
        });

        (new ChildThemeStyles())->enqueueBlockStyles();

        $this->assertSame(['core/button', 'woocommerce/product-price'], array_keys($calls));
        $this->assertSame('loopress-block-woocommerce-product-price', $calls['woocommerce/product-price']['handle']);
        $this->assertSame('https://site.test/wp-content/themes/twentytwentyfive-loopress/blocks/core/button.css', $calls['core/button']['src']);
        $this->assertSame("{$this->dir}/blocks/core/button.css", $calls['core/button']['path']);
    }

    public function test_adds_the_editor_style(): void
    {
        Functions\expect('add_editor_style')->once()->with('style.css');
        $GLOBALS['editor_styles'] = ['style.css', 'assets/editor.css'];

        (new ChildThemeStyles())->addEditorStyle();

        // The parent's own entry is gone, add_editor_style() (stubbed) appends it last.
        $this->assertSame(['assets/editor.css'], array_values((array) $GLOBALS['editor_styles']));
        unset($GLOBALS['editor_styles']);
    }

    public function test_does_nothing_unless_the_loopress_child_is_active(): void
    {
        foreach (['twentytwentyfive', 'my-child'] as $stylesheet) {
            $this->stylesheet = $stylesheet;
            Functions\expect('wp_enqueue_style')->never();
            Functions\expect('wp_enqueue_block_style')->never();
            Functions\expect('add_editor_style')->never();

            $styles = new ChildThemeStyles();
            $styles->enqueueStyle();
            $styles->enqueueBlockStyles();
            $styles->addEditorStyle();
        }
        $this->addToAssertionCount(1);
    }

    /**
     * The stylesheets enqueued on a right-to-left site, in order.
     *
     * @param array<string, \stdClass> $registered
     *
     * @return array<string, string>
     */
    private function enqueueRightToLeft(array $registered): array
    {
        $calls = [];
        Functions\when('wp_styles')->justReturn((object) ['registered' => $registered]);
        Functions\when('wp_enqueue_style')->alias(static function (string $handle, string $src) use (&$calls): void {
            $calls[$handle] = $src;
        });
        Functions\when('wp_style_add_data')->justReturn(true);
        Functions\when('is_rtl')->justReturn(true);

        (new ChildThemeStyles())->enqueueStyle();

        return $calls;
    }

    /** A parent theme's handle on the child's style.css, as get_stylesheet_uri() gives it. */
    private function parentStyle(string $rtl = ''): \stdClass
    {
        return (object) [
            'src'   => 'https://site.test/wp-content/themes/twentytwentyfive-loopress/style.css',
            'extra' => $rtl === '' ? [] : ['rtl' => $rtl],
        ];
    }
}
