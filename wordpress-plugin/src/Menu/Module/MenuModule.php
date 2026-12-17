<?php

declare(strict_types=1);

namespace Loopress\Menu\Module;

use Loopress\Contract\Module;
use Loopress\Menu\RestApi\MenuController;

final readonly class MenuModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(private MenuController $controller) {}

    public function boot(): void
    {
        add_action('rest_api_init', function (): void {
            $this->controller->register_routes();
        });
    }
}
