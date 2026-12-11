<?php

declare(strict_types=1);

namespace Loopress\Snapshots\Module;

use Loopress\Contract\Module;
use Loopress\Snapshots\RestApi\SnapshotsController;

final readonly class SnapshotsModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(
        private SnapshotsController $controller,
    ) {}

    public function boot(): void
    {
        add_action('rest_api_init', [$this->controller, 'register_routes']);
    }
}
