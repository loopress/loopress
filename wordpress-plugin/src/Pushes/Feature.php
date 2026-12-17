<?php

declare(strict_types=1);

namespace Loopress\Pushes;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Pushes\Module\PushesModule;

/**
 * The push log: the pushes the CLI reports, shown in the admin's Overview tab.
 * Shipped in both editions, listed in Plugin.php.
 * @psalm-api
 */
final class Feature implements FeatureProvider
{
    /** @return array<string, mixed> */
    public static function definitions(): array
    {
        return [];
    }

    /** @return array<int, class-string<Module>> */
    public static function moduleClasses(): array
    {
        return [PushesModule::class];
    }
}
