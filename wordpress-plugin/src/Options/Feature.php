<?php

declare(strict_types=1);

namespace Loopress\Options;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Options\Module\OptionsModule;

/**
 * WordPress options (`lps option`).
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
        return [OptionsModule::class];
    }
}
