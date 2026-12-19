<?php

declare(strict_types=1);

namespace Loopress\Pushes;

use Loopress\Contract\Module;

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

    // Tells, on the screen itself, that its settings are deployed from the site's code and that a
    // change made here is shown to the developer at their next deployment (which stops until they
    // decide). Only once the resource was actually pushed to this site, so a site that never syncs,
    // say, its menus never sees the notice on the Menus screen.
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
            '<div class="notice notice-warning"><p>%s</p></div>',
            esc_html(sprintf(
                /* translators: %s: how long ago, e.g. "2 hours". */
                __('Your developer deploys the settings of this screen from the site\'s code (last time %s ago). A change made here to an existing item is shown to them at their next deployment, which stops until they decide to keep it or replace it. An item deleted here is recreated by the next deployment.', 'loopress'),
                human_time_diff($at === false ? time() : $at),
            )),
        );
    }
}
