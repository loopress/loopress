<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Hooks\RestApi;

use Loopress\Hooks\Attribute\Action;
use Loopress\Tests\Stubs\FixtureException;

final class HookLoaderTestFixtureThrowingActionStrict
{
    #[Action('init', onError: 'throw')]
    public function onInit(): never
    {
        throw new FixtureException('boom');
    }
}
