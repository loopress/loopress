<?php

declare(strict_types=1);

namespace Loopress\Api;

use Loopress\Api\RestApi\ApiFilesController;
use Loopress\Api\RestApi\ApiNamespaceController;
use Loopress\Api\RestApi\RouteLoader;
use Loopress\Contract\Module;

final readonly class ApiModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private ApiFilesController $controller,
        private ApiNamespaceController $namespaceController,
        private RouteLoader $routeLoader,
    ) {}

    public function boot(): void
    {
        // Push log entries reported by this feature's `lps` command (the shared Pushes module
        // reads them through this filter, never referenced from here by class).
        add_filter('loopress_push_resources', static fn(array $resources): array => $resources + ['route:push' => ['label' => 'REST routes', 'routes' => ['/api-files']]]);

        add_filter('loopress_notifications', fn(array $items): array => $this->controller->addLoadErrorNotifications($items, __('REST route', 'loopress'), 'lps route push'));
        add_action('rest_api_init', function (): void {
            $this->controller->register_routes();
            $this->namespaceController->register_routes();
            $this->routeLoader->loadAndRegister();
        });
    }
}
