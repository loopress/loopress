<?php

declare(strict_types=1);

namespace Loopress\SiteReport;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;

/**
 * Entry point of the site reports feature: with a site token pasted in the Settings tab, the
 * site sends its versions, installed plugins, pending updates, Site Health counts and the drift status of pushed resources to the
 * Loopress console twice a day, and the errors of the profile logs every hour. Full-only (see scripts/build-flavor.cjs): Loopress Light must
 * never phone home.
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
        return [SiteReportModule::class];
    }
}
