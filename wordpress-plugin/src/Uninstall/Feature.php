<?php

declare(strict_types=1);

namespace Loopress\Uninstall;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Uninstall\Module\UninstallNoticeModule;

/**
 * What uninstall.php deletes, listed on the Plugins screen before anyone deletes the plugin.
 * Full-only like every other Full feature (see scripts/build-flavor.cjs): Light ships no
 * uninstall.php and writes nothing under wp-content/loopress/.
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
        return [UninstallNoticeModule::class];
    }
}
