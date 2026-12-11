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
    /** @psalm-api built by the DI container */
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
        $api    = count($this->api->listSlugs());
        $hooks  = count($this->hooks->listSlugs());
        $blocks = count($this->blocks->listSlugs());
        $apps   = count($this->apps->listAppNames());

        $parts = array_values(array_filter([
            /* translators: %d: number of API route files */
            $api === 0 ? null : sprintf(_n('%d API route', '%d API routes', $api, 'loopress'), $api),
            /* translators: %d: number of hook files */
            $hooks === 0 ? null : sprintf(_n('%d hook', '%d hooks', $hooks, 'loopress'), $hooks),
            /* translators: %d: number of dynamic blocks */
            $blocks === 0 ? null : sprintf(_n('%d block', '%d blocks', $blocks, 'loopress'), $blocks),
            /* translators: %d: number of apps */
            $apps === 0 ? null : sprintf(_n('%d app', '%d apps', $apps, 'loopress'), $apps),
            is_dir(WP_CONTENT_DIR . '/loopress/vendor') ? __('the Composer vendor folder', 'loopress') : null,
        ], static fn(?string $part): bool => $part !== null));
        if ($parts === []) {
            return null;
        }

        $last = array_pop($parts);
        $list = $parts === []
            ? $last
            : sprintf(
                /* translators: 1: comma-separated items, 2: the last item */
                __('%1$s and %2$s', 'loopress'),
                implode(__(', ', 'loopress'), $parts),
                $last,
            );

        return sprintf(
            /* translators: %s: what is deleted, e.g. "3 API routes, 2 hooks and the Composer vendor folder" */
            __('Deleting Loopress also deletes %s from wp-content/loopress/. Push again from Git to restore them.', 'loopress'),
            $list,
        );
    }
}
