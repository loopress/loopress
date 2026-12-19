<?php

declare(strict_types=1);

namespace Loopress\Options;

use Loopress\Contract\Module;

final readonly class OptionsModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(private OptionsController $controller) {}

    public function boot(): void
    {
        add_action('rest_api_init', function (): void {
            $this->controller->register_routes();
        });
    }
}
