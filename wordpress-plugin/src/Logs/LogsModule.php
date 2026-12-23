<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Contract\Module;

final readonly class LogsModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(private LogsController $controller) {}

    public function boot(): void
    {
        add_action('rest_api_init', fn() => $this->controller->register_routes());
    }
}
