<?php

declare(strict_types=1);

namespace Loopress\Update;

use Loopress\Contract\Module;
use Loopress\Update\Infrastructure\PluginUpdater;
use Loopress\Update\RestApi\UpdateController;
use Loopress\Update\RestApi\UsageStatsController;

/**
 * The Loopress Full update flow: a read-only version check exposed over REST and rendered
 * by the admin React app as an early heads-up, plus PluginUpdater wiring the same check
 * into WordPress's native Plugins-page update UI, where the actual download and install
 * happens.
 */
final readonly class UpdateCheckModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private UpdateController $controller,
        private UsageStatsController $usageStatsController,
        private PluginUpdater $updater,
    ) {}

    public function boot(): void
    {
        add_action('rest_api_init', fn() => $this->controller->register_routes());
        add_action('rest_api_init', fn() => $this->usageStatsController->register_routes());
        add_filter('loopress_notifications', static function (array $items): array {
            if (UsageStats::answer() === null) {
                $items[] = ['id' => 'consent-usage-stats', 'status' => 'info', 'label' => __('Send anonymous usage statistics to Loopress?', 'loopress')];
            }

            return $items;
        });
        $this->updater->register();
    }
}
