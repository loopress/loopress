<?php

declare(strict_types=1);

namespace Loopress\Menu\Module;

use Loopress\Contract\Module;
use Loopress\Menu\RestApi\MenuController;
use Loopress\Menu\Service\MenuService;

final readonly class MenuModule implements Module
{
    private MenuService $service;

    /** @psalm-api built by the DI container */
    public function __construct()
    {
        $this->service = new MenuService();
    }

    public function boot(): void
    {
        add_action('rest_api_init', function (): void {
            (new MenuController($this->service))->register_routes();
        });
    }
}
