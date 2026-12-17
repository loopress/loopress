<?php

declare(strict_types=1);

namespace Loopress\Content;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Content\Module\ContentModule;

/**
 * Content read page by page, and replaced on a local site only (`lps content`).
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
        return [ContentModule::class];
    }
}
