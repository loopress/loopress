<?php

declare(strict_types=1);

namespace Loopress\AdminPage;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\AdminPage\Module\AdminPageModule;

/**
 * The Loopress admin screen and its admin bar node.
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
        return [AdminPageModule::class];
    }
}
