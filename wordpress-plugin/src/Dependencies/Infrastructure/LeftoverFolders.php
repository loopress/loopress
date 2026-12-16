<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Infrastructure;

use Loopress\Infrastructure\Narrow;

/**
 * After a Composer run, the folders of the packages it dropped from composer.lock that are still
 * on disk. Composer saying it removed a package is not proof: a package missing from its
 * installed repository is dropped from the lock without its folder being deleted.
 */
final class LeftoverFolders
{
    /**
     * @param ?string $previousLock composer.lock before the run, which says each removed package's type
     * @param list<string> $removed package names the run dropped from the lock
     * @param array<array-key, mixed> $composerJson the composer.json the run used
     * @param string $projectDir the directory Composer ran in
     * @return array<string, string> package name to the folder still on disk
     */
    public static function find(?string $previousLock, array $removed, array $composerJson, string $projectDir): array
    {
        $packages = self::lockedPackages($previousLock);
        $extra    = Narrow::map($composerJson['extra'] ?? []);
        $paths    = Narrow::map($extra['installer-paths'] ?? []);
        $config   = Narrow::map($composerJson['config'] ?? []);
        $vendor   = Narrow::string($config['vendor-dir'] ?? null, 'vendor');
        $vendor   = str_starts_with($vendor, '/') ? $vendor : rtrim($projectDir, '/') . '/' . $vendor;

        $left = [];
        foreach ($removed as $name) {
            $package = $packages[$name] ?? [];
            $type    = Narrow::string($package['type'] ?? null, 'library');
            $path    = in_array($type, WordPressPackageInstaller::TYPES, true)
                ? WordPressPackageInstaller::resolvePath($paths, $name, $type, Narrow::map($package['extra'] ?? []), $projectDir)
                : null;
            $path ??= rtrim($vendor, '/') . '/' . $name;

            if (is_dir($path)) {
                $real        = realpath($path);
                $left[$name] = $real === false ? rtrim($path, '/') : $real;
            }
        }

        return $left;
    }

    /** @return array<string, array<string, mixed>> */
    private static function lockedPackages(?string $lock): array
    {
        $data = $lock === null ? null : json_decode($lock, true);
        if (!is_array($data)) {
            return [];
        }

        $packages = [];
        foreach ([...(array) ($data['packages'] ?? []), ...(array) ($data['packages-dev'] ?? [])] as $package) {
            $package = Narrow::map($package);
            $name    = Narrow::string($package['name'] ?? null);
            if ($name !== '') {
                $packages[$name] = $package;
            }
        }

        return $packages;
    }
}
