<?php

declare(strict_types=1);

namespace Loopress\Settings;

use Loopress\Contract\Module;

final readonly class SettingsModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(private SettingsController $controller) {}

    public function boot(): void
    {
        add_action('rest_api_init', fn() => $this->controller->register_routes());
    }
}
