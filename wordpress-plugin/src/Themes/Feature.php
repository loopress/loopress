<?php

declare(strict_types=1);

namespace Loopress\Themes;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Themes\Module\ThemesModule;

/**
 * Switching the active theme (`lps theme activate`).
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
        return [ThemesModule::class];
    }
}
