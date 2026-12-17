<?php

declare(strict_types=1);

namespace Loopress\Acf\Module;

use Loopress\Acf\RestApi\AcfController;
use Loopress\Contract\Module;

final readonly class AcfModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(private AcfController $controller) {}

    public function boot(): void
    {
        add_action('rest_api_init', function (): void {
            $this->controller->register_routes();
        });
    }
}
