<?php

declare(strict_types=1);

namespace Loopress\Uninstall\Module;

use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Blocks\Infrastructure\BlocksDirectory;
use Loopress\Contract\Module;
use Loopress\Hooks\Infrastructure\HooksDirectory;

/**
 * Deleting the plugin runs uninstall.php, which removes all of wp-content/loopress/ behind
 * WordPress's generic confirmation, and WordPress has no hook to extend that prompt. So the
 * plugin's own row on the Plugins screen says what would go, counted from disk.
 *
 * Shown while the plugin is active, the only time its code runs: WordPress loads no code of
 * an inactive plugin, which is when the Delete link appears.
 */
final readonly class UninstallNoticeModule implements Module
{
    public function __construct(
        private ApiDirectory $api,
        private HooksDirectory $hooks,
        private BlocksDirectory $blocks,
        private AppsDirectory $apps,
    ) {
    }

    public function boot(): void
    {
        add_action('after_plugin_row_' . LOOPRESS_PLUGIN_SLUG . '/loopress.php', [$this, 'renderRow']);
    }

    public function renderRow(): void
    {
        if (!current_user_can('delete_plugins')) {
            return;
        }

        $message = $this->message();
        if ($message === null) {
            return;
        }

        echo '<tr class="plugin-update-tr active"><td colspan="4" class="plugin-update colspanchange">'
            . '<div class="notice inline notice-warning notice-alt"><p>' . esc_html($message) . '</p></div>'
            . '</td></tr>';
    }

    // Null when wp-content/loopress/ holds nothing uninstall.php would delete that a push wrote.
    public function message(): ?string
    {
        $parts = array_values(array_filter([
            $this->quantity(count($this->api->listSlugs()), 'API route', 'API routes'),
            $this->quantity(count($this->hooks->listSlugs()), 'hook', 'hooks'),
            $this->quantity(count($this->blocks->listSlugs()), 'block', 'blocks'),
            $this->quantity(count($this->apps->listAppNames()), 'app', 'apps'),
            is_dir(WP_CONTENT_DIR . '/loopress/vendor') ? 'the Composer vendor folder' : null,
        ], static fn(?string $part): bool => $part !== null));
        if ($parts === []) {
            return null;
        }

        $last = array_pop($parts);
        $list = $parts === [] ? $last : implode(', ', $parts) . ' and ' . $last;

        return sprintf(
            /* translators: %s: what is deleted, e.g. "3 API routes, 2 hooks and the Composer vendor folder" */
            __('Deleting Loopress also deletes %s from wp-content/loopress/. Push again from Git to restore them.', 'loopress'),
            $list,
        );
    }

    private function quantity(int $count, string $singular, string $plural): ?string
    {
        return $count === 0 ? null : $count . ' ' . ($count === 1 ? $singular : $plural);
    }
}
