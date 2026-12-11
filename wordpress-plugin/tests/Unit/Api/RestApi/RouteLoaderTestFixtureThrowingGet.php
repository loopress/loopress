<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Api\RestApi;

use Loopress\Tests\Stubs\FixtureException;

final class RouteLoaderTestFixtureThrowingGet
{
    /** @return array<string, mixed> */
    public function get(): array
    {
        throw new FixtureException('boom');
    }
}
