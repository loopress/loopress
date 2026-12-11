<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Api\RestApi;

use Loopress\Tests\Stubs\FixtureException;
use WP_REST_Request;

final class RouteLoaderTestFixtureThrowingPermission
{
    /** @return array<string, mixed> */
    public function get(): array
    {
        return [];
    }

    public function permission(WP_REST_Request $request): bool
    {
        throw new FixtureException('boom');
    }
}
