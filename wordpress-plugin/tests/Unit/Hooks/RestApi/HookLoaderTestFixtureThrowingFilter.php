<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Hooks\RestApi;

use Loopress\Hooks\Attribute\Filter;
use Loopress\Tests\Stubs\FixtureException;

final class HookLoaderTestFixtureThrowingFilter
{
    #[Filter('the_content')]
    public function tweak(string $content): string
    {
        throw new FixtureException("boom on: {$content}");
    }
}
