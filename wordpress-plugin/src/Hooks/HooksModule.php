<?php

declare(strict_types=1);

namespace Loopress\Hooks;

use Loopress\Contract\Module;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Hooks\RestApi\HookFilesController;
use Loopress\Hooks\RestApi\HookLoader;
use Loopress\Shared\AutoloadedOptions;

final readonly class HooksModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private HookFilesController $controller,
        private HookLoader $hookLoader,
    ) {}

    public function boot(): void
    {
        // Push log entries reported by this feature's `lps` command (the shared Pushes module
        // reads them through this filter, never referenced from here by class).
        add_filter('loopress_push_resources', static fn(array $resources): array => $resources + ['hook:push' => ['label' => 'Hooks', 'routes' => ['/hook-files']]]);

        // The management endpoint (hook-files) is a REST route like any other, only ever
        // called by `lps hook push`/`pull`/`list`, so it registers on 'rest_api_init' same as
        // ApiFilesController. loadAndRegister() itself binds real add_action()/add_filter()
        // calls straight from here instead: those have to be in place before whatever WP event
        // they target actually fires, and 'rest_api_init' never runs on a plain page load or a
        // wp-cron.php pseudo-request. Plugin::__construct() itself already runs on
        // 'plugins_loaded' at priority 1 (see loopress.php), early enough for virtually every
        // WP hook except 'plugins_loaded' at priority <= 1 or something earlier still
        // ('muplugins_loaded'): an ordinary plugin limitation, not something hooks/ can lift.
        add_filter('loopress_notifications', fn(array $items): array => $this->controller->addLoadErrorNotifications($items, __('Hook', 'loopress'), 'lps hook push'));
        add_action('rest_api_init', function (): void {
            $this->controller->register_routes();
        });

        // Written and read back by loadAndRegister() on every request.
        add_filter(AutoloadedOptions::FILTER, static fn(array $options): array => $options + [
            HooksDirectory::LOAD_ERRORS_OPTION     => [],
            HooksDirectory::SCHEDULED_CRONS_OPTION => [],
        ]);

        $this->hookLoader->loadAndRegister();
    }
}
