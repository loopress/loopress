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

    public function test_a_right_to_left_site_keeps_the_parent_handle_rtl_sheet(): void
    {
        (new Filesystem())->dumpFile("{$this->dir}/style-rtl.css", '.r{}');
        $own = $this->parentStyle('https://site.test/wp-content/themes/twentytwentyfive/rtl.css');
        $replace = $this->parentStyle('replace');
        Functions\when('wp_styles')->justReturn((object) ['registered' => ['parent-own' => $own, 'parent-replace' => $replace]]);
        Functions\when('wp_enqueue_style')->justReturn(null);
        Functions\when('wp_style_add_data')->justReturn(true);
        Functions\when('is_rtl')->justReturn(true);

        (new ChildThemeStyles())->enqueueStyle();

        $this->assertSame('https://site.test/wp-content/themes/twentytwentyfive/rtl.css', $own->src);
        $this->assertSame('https://site.test/wp-content/themes/twentytwentyfive-loopress/style-rtl.css', $replace->src);
        $this->assertSame([], $own->extra);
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

    /** A parent theme's handle on the child's style.css, as get_stylesheet_uri() gives it. */
    private function parentStyle(string $rtl = ''): \stdClass
    {
        return (object) [
            'src'   => 'https://site.test/wp-content/themes/twentytwentyfive-loopress/style.css',
            'extra' => $rtl === '' ? [] : ['rtl' => $rtl],
        ];
    }
}
