<?php

declare(strict_types=1);

namespace Loopress\Pages\Frontend;

use Loopress\Pages\RestApi\ChildThemeController;

/**
 * Loads the theme CSS `lps theme child push` writes into the Loopress child theme. WordPress
 * never enqueues a theme's style.css by itself, block theme or not, so this does it, plus one
 * wp_enqueue_block_style() per blocks/<namespace>/<block>.css, which WordPress only prints on
 * pages that render that block. Nothing happens unless the Loopress child is the active theme.
 */
final class ChildThemeStyles
{
    public const string HANDLE = 'loopress-child-theme';

    // After the parent theme's own enqueues (default priority), so the project's CSS wins at
    // equal specificity.
    public const int PRIORITY = 9999;

    public function register(): void
    {
        add_action('wp_enqueue_scripts', [$this, 'enqueueStyle'], self::PRIORITY);
        add_action('after_setup_theme', [$this, 'addEditorStyle'], self::PRIORITY);
        add_action('init', [$this, 'enqueueBlockStyles']);
    }

    public function enqueueStyle(): void
    {
        $dir = $this->activeChildDirectory();
        if ($dir === null) {
            return;
        }

        // A parent that enqueues get_stylesheet_uri() loads this same file, early. Its handle stays,
        // without a file, for what depends on it or was added inline to it.
        $uri = get_stylesheet_uri();
        // Every registered handle: one only reached as a dependency is printed too.
        foreach (wp_styles()->registered as $handle => $style) {
            if ($handle === self::HANDLE || $style->src !== $uri) {
                continue;
            }

            $rtl = $style->extra['rtl'] ?? false;
            $style->src = false;
            // A handle without a file prints no RTL sheet either, so that sheet takes its place.
            if ($rtl !== false && is_rtl()) {
                unset($style->extra['rtl']);
                $derived = is_file("{$dir}/style-rtl.css") ? str_replace('style.css', 'style-rtl.css', $uri) : false;
                $style->src = is_string($rtl) && $rtl !== 'replace' ? $rtl : $derived;
            }
        }

        $path = "{$dir}/style.css";
        // The file's mtime as version: every push changes the URL, so no stale cached stylesheet.
        wp_enqueue_style(self::HANDLE, $uri, [], (string) filemtime($path));
        // With a path, WordPress inlines the stylesheet when it's small (wp_maybe_inline_styles).
        wp_style_add_data(self::HANDLE, 'path', $path);
    }

    // Block themes support editor styles already, this makes the editor iframe load style.css too.
    public function addEditorStyle(): void
    {
        if ($this->activeChildDirectory() === null) {
            return;
        }

        // The editor prints these in order: a parent that lists its own `style.css` (which resolves
        // to this file) would otherwise load it early, and a second time.
        global $editor_styles;
        // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited -- WordPress has no function to move one editor style, add_editor_style() below appends it back.
        $editor_styles = array_filter((array) $editor_styles, static fn(mixed $style): bool => $style !== 'style.css');
        add_editor_style('style.css');
    }

    public function enqueueBlockStyles(): void
    {
        $dir = $this->activeChildDirectory();
        if ($dir === null) {
            return;
        }

        $uri = get_stylesheet_directory_uri();
        foreach (self::blockStyles($dir) as $name => $path) {
            wp_enqueue_block_style($name, [
                'handle' => 'loopress-block-' . str_replace('/', '-', $name),
                'src'    => "{$uri}/blocks/{$name}.css",
                'path'   => $path,
                'ver'    => (string) filemtime($path),
            ]);
        }
    }

    /**
     * The child's blocks/<namespace>/<block>.css files, by block name.
     *
     * @return array<string, string>
     */
    public static function blockStyles(string $childDir): array
    {
        $files = glob("{$childDir}/blocks/*/*.css");
        $styles = [];
        foreach ($files === false ? [] : $files as $path) {
            $styles[basename(dirname($path)) . '/' . basename($path, '.css')] = $path;
        }
        ksort($styles);

        return $styles;
    }

    private function activeChildDirectory(): ?string
    {
        $stylesheet = get_stylesheet();
        $isOurChild = str_ends_with($stylesheet, ChildThemeController::SUFFIX) && get_template() !== $stylesheet;

        return $isOurChild ? get_stylesheet_directory() : null;
    }
}
