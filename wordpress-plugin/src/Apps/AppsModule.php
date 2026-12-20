<?php

declare(strict_types=1);

namespace Loopress\Apps;

use Loopress\Apps\Frontend\AppAssetEnqueuer;
use Loopress\Apps\Frontend\AppShortcode;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Contract\Module;
use Loopress\Shared\SiteHealth;

final readonly class AppsModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private AppsController $controller,
        private AppShortcode $shortcode,
        private AppAssetEnqueuer $enqueuer,
        private AppsDirectory $directory,
        private AppsDiagnostics $diagnostics,
    ) {}

    public function boot(): void
    {
        // Push log entries reported by this feature's `lps` command (the shared Pushes module
        // reads them through this filter, never referenced from here by class).
        add_filter('loopress_push_resources', static fn(array $resources): array => $resources + ['app:push' => ['label' => 'Single-page apps', 'routes' => ['/apps']]]);

        add_filter('loopress_notifications', function (array $items): array {
            foreach ($this->diagnostics->getDiagnostics()['issues'] as $issue) {
                $items[] = ['id' => 'apps-' . $issue['code'], 'status' => 'warning', 'label' => $issue['message']];
            }

            return $items;
        });
        add_action('rest_api_init', function (): void {
            $this->controller->register_routes();
        });

        add_action('init', function (): void {
            // ensureExists() also runs on rest_api_init (in the controller); repeated here so
            // a Git-based deploy that never calls `lps app push` still gets the anti-listing
            // index.php and the PHP-off .htaccess under apps/. In wp-admin it also brings an
            // outdated .htaccess up to date; on the front end, once it exists, one stat only.
            if (is_admin()) {
                $this->directory->ensureExists();
            } else {
                $this->directory->ensureExistsIfMissing();
            }
            add_shortcode(AppShortcode::TAG, [$this->shortcode, 'render']);
        });

        add_filter('script_loader_tag', [$this->enqueuer, 'filterModuleType'], 10, 2);

        SiteHealth::register(
            'loopress_apps',
            __('Loopress single-page apps', 'loopress'),
            'code',
            fn(): array => $this->diagnostics->getDiagnostics()['issues'],
        );
    }
}
