<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Api\RestApi;

final class RouteLoaderTestFixtureNoVerbs
{
    public function notAVerb(): void
    {
        // Fixture: a method whose name is not an HTTP verb, so the loader skips it.
    }
}
