<?php

declare(strict_types=1);

namespace Loopress\Pushes\Module;

use Loopress\Contract\Module;
use Loopress\Pushes\PushLog;
use Loopress\Pushes\RestApi\PushesController;

final readonly class PushesModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private PushesController $controller,
        private PushLog $log,
    ) {}

    public function boot(): void
    {
        add_action('rest_api_init', [$this->controller, 'register_routes']);
        add_action('admin_notices', [$this, 'renderManagedNotice']);
    }

    // Warns, on the screen itself, that an edit made there is temporary: the next push from the
    // repository overwrites it. Only once the resource was actually pushed to this site, so a
    // site that never syncs, say, its menus never sees the warning on the Menus screen.
    public function renderManagedNotice(): void
    {
        $screen   = get_current_screen();
        $resource = $screen === null ? null : PushLog::resourceForScreen($screen->id);
        $push     = $resource === null ? null : $this->log->lastPush($resource);
        if ($resource === null || $push === null) {
            return;
        }

        $at = strtotime((string) $push['at']);
        printf(
            '<div class="notice notice-warning"><p><strong>%s</strong> %s</p></div>',
            esc_html__('Managed by Loopress.', 'loopress'),
            esc_html(sprintf(
                /* translators: 1: how long ago, e.g. "2 hours", 2: the CLI command without "lps", e.g. "menu push". */
                __('Last pushed %1$s ago with "lps %2$s". Changes made here are overwritten by the next push: make them in your repository instead.', 'loopress'),
                human_time_diff($at === false ? time() : $at),
                str_replace(':', ' ', $resource),
            )),
        );
    }
}
