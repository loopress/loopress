<?php

declare(strict_types=1);

namespace Loopress\Uninstall;

use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Blocks\BlocksDirectory;
use Loopress\Contract\Module;
use Loopress\Hooks\Infrastructure\HooksDirectory;

/**
 * Deleting the plugin runs uninstall.php, which removes all of wp-content/loopress/ behind
 * WordPress's generic confirmation, and WordPress has no hook to extend that prompt. So the
 * plugin's own row on the Plugins screen says what would go, counted from disk.
 *
 * Shown while the plugin is active, the only time its code runs: WordPress loads no code of
 * an inactive plugin, which is when the Delete link appears. Only Deactivate is reachable.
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
        add_action('admin_print_footer_scripts-plugins.php', [$this, 'renderDeactivateDialog']);
    }

    // The Delete link only exists once the plugin is inactive and no code of ours runs then, so the
    // warning is a dialog on Deactivate, the last click that still reaches this code.
    public function renderDeactivateDialog(): void
    {
        $message = current_user_can('delete_plugins') ? $this->message() : null;
        if ($message === null) {
            return;
        }

        $selector = 'tr[data-plugin="' . LOOPRESS_PLUGIN_SLUG . '/loopress.php"] .deactivate a';
        echo '<dialog id="loopress-uninstall-dialog" style="border:0;border-radius:8px;padding:24px;max-width:440px;box-shadow:0 10px 40px rgba(0,0,0,.3)">'
            . '<h2 style="margin:0 0 12px">' . esc_html__('Deactivate Loopress?', 'loopress') . '</h2>'
            . '<p style="margin:0 0 20px;font-size:14px">' . esc_html($message) . '</p>'
            . '<form method="dialog" style="display:flex;gap:8px;justify-content:flex-end">'
            . '<button class="button" value="cancel">' . esc_html__('Cancel', 'loopress') . '</button>'
            . '<button class="button button-primary" value="ok">' . esc_html__('Deactivate', 'loopress') . '</button>'
            . '</form></dialog>'
            . '<script>(function(){var d=document.getElementById("loopress-uninstall-dialog"),'
            . 'a=document.querySelector(' . wp_json_encode($selector) . ');if(!a)return;'
            . 'a.addEventListener("click",function(e){e.preventDefault();d.showModal()});'
            . 'd.addEventListener("close",function(){if(d.returnValue==="ok")location.href=a.href})})()</script>';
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
