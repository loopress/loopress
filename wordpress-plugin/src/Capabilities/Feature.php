<?php

declare(strict_types=1);

namespace Loopress\Capabilities;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Capabilities\Module\CapabilitiesModule;

/**
 * What the plugin offers, read by the CLI (`loopress/v1/capabilities`).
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
        return [CapabilitiesModule::class];
    }
}
