<?php

declare(strict_types=1);

namespace Loopress\PostTypes;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\PostTypes\Module\PostTypesModule;

/**
 * Post types, taxonomies, post meta keys and roles declared as JSON files (`lps cpt`, `lps taxonomy`, `lps meta`, `lps role`).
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
        return [PostTypesModule::class];
    }
}
