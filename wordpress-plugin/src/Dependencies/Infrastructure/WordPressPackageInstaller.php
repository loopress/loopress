<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Infrastructure;

use Composer\Installer\LibraryInstaller;
use Composer\Package\PackageInterface;

/**
 * Installs wordpress-plugin, wordpress-theme and wordpress-muplugin packages where the site's
 * composer.json `extra.installer-paths` says, the subset of composer/installers Loopress needs.
 * Registered directly on the Composer instance (LoopressComposerApplication), so Composer runs
 * with --no-plugins: no Composer plugin from the site's vendor/ is ever loaded in process.
 */
final class WordPressPackageInstaller extends LibraryInstaller
{
    public const TYPES = ['wordpress-plugin', 'wordpress-theme', 'wordpress-muplugin'];

    public function supports(string $packageType): bool
    {
        return in_array($packageType, self::TYPES, true);
    }

    public function getInstallPath(PackageInterface $package): string
    {
        $template = $this->findTemplate($package);
        if ($template === null) {
            return parent::getInstallPath($package);
        }

        $prettyName = $package->getPrettyName();
        $parts  = explode('/', $prettyName, 2);
        $name   = $parts[1] ?? $parts[0];
        $vendor = isset($parts[1]) ? $parts[0] : '';
        $path = strtr($template, ['{$name}' => $name, '{$vendor}' => $vendor, '{$type}' => $package->getType()]);

        // Relative paths resolve against the project directory, like composer/installers does
        // (Composer runs with --working-dir, so that is the current directory).
        return str_starts_with($path, '/') ? $path : rtrim((string) getcwd(), '/') . '/' . $path;
    }

    private function findTemplate(PackageInterface $package): ?string
    {
        $extra = $this->composer->getPackage()->getExtra();
        $paths = isset($extra['installer-paths']) && is_array($extra['installer-paths']) ? $extra['installer-paths'] : [];

        foreach ($paths as $template => $matchers) {
            foreach ((array) $matchers as $matcher) {
                if ($matcher === 'type:' . $package->getType() || $matcher === $package->getPrettyName()) {
                    return (string) $template;
                }
            }
        }

        return null;
    }
}
