<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;

/**
 * The Logs tab (the end of the site's PHP log files, read-only) and the Performance tab (the
 * requests Shared\Profiler logs, summed up). Full only, like every tab besides Overview and Config.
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
        return [LogsModule::class];
    }
}
