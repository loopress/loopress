<?php

declare(strict_types=1);

namespace Loopress\Snapshots;

use Loopress\Contract\FeatureProvider;
use Loopress\Contract\Module;
use Loopress\Snapshots\Module\SnapshotsModule;

/**
 * Snapshots the CLI takes around a push, read back for a rollback and the outside-edit guard.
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
        return [SnapshotsModule::class];
    }
}
