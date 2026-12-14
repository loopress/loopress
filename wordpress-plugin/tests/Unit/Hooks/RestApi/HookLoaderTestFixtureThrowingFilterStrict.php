<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Hooks\RestApi;

use Loopress\Hooks\Attribute\Filter;
use Loopress\Tests\Stubs\FixtureException;

final class HookLoaderTestFixtureThrowingFilterStrict
{
    #[Filter('the_content', onError: 'throw')]
    public function tweak(string $content): string
    {
        throw new FixtureException("boom on: {$content}");
    }
}
