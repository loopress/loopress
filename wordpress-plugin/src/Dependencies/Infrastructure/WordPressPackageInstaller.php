<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Infrastructure;

use Composer\Installer\LibraryInstaller;
use Composer\Package\PackageInterface;
use Loopress\Dependencies\Exception\InvalidInstallerNameException;

/**
 * Installs wordpress-plugin, wordpress-theme and wordpress-muplugin packages where the site's
 * composer.json `extra.installer-paths` says, the subset of composer/installers Loopress needs.
 * Registered directly on the Composer instance (LoopressComposerApplication), so Composer runs
 * with --no-plugins: no Composer plugin from the site's vendor/ is ever loaded in process.
 */
final class WordPressPackageInstaller extends LibraryInstaller
{
    public const array TYPES = ['wordpress-plugin', 'wordpress-theme', 'wordpress-muplugin'];

    public function supports(string $packageType): bool
    {
        return in_array($packageType, self::TYPES, true);
    }

    public function getInstallPath(PackageInterface $package): string
    {
        $extra = $this->composer->getPackage()->getExtra();
        // Relative paths resolve against the project directory, like composer/installers does
        // (Composer runs with --working-dir, so that is the current directory).
        $path = self::resolvePath(
            isset($extra['installer-paths']) && is_array($extra['installer-paths']) ? $extra['installer-paths'] : [],
            $package->getPrettyName(),
            $package->getType(),
            $package->getExtra(),
            (string) getcwd(),
            $this->composer->getRepositoryManager()->getLocalRepository()->hasPackage($package),
        );

        return $path ?? parent::getInstallPath($package);
    }

    /**
     * Where a package of one of TYPES goes under the root composer.json `extra.installer-paths`,
     * or null when no template matches it. Throws InvalidInstallerNameException when the package's
     * own `installer-name` is not a single folder name, unless the package is already $installed and the
     * name stays inside the template's folder (a/b accepted before this check existed), so Composer
     * can still update or remove it. Shared with LeftoverFolders, which checks after a
     * Composer run that a removed package left no folder behind.
     *
     * @param array<array-key, mixed> $installerPaths
     * @param array<array-key, mixed> $packageExtra
     * @param bool $installed Whether the package is already installed or locked.
     */
    public static function resolvePath(array $installerPaths, string $prettyName, string $type, array $packageExtra, string $baseDir, bool $installed = false): ?string
    {
        $parts            = explode('/', $prettyName, 2);
        [$vendor, $name] = isset($parts[1]) ? [$parts[0], $parts[1]] : ['', $parts[0]];

        $template = null;
        foreach ($installerPaths as $candidate => $matchers) {
            foreach ((array) $matchers as $matcher) {
                if ($matcher === 'type:' . $type || $matcher === 'vendor:' . $vendor || $matcher === $prettyName) {
                    $template = (string) $candidate;
                    break 2;
                }
            }
        }
        if ($template === null) {
            return null;
        }

        // A package can name its own folder, as composer/installers allows.
        if (isset($packageExtra['installer-name']) && is_string($packageExtra['installer-name']) && $packageExtra['installer-name'] !== '') {
            $name = $packageExtra['installer-name'];
            // One folder name only: the package is third-party input, and Composer deletes the
            // folder on removal or update. Never fall back to the package name, that would
            // install it somewhere the developer did not expect.
            if (!self::isOneFolderName($name) && (!$installed || !self::isContainedPath($name))) {
                // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Composer output, not HTML.
                throw new InvalidInstallerNameException(
                    "{$prettyName} sets an invalid extra.installer-name: it must be a single folder name, "
                    . 'without a slash, a backslash or a NUL byte, and not "." or "..". Remove or fix it in the package.',
                );
                // phpcs:enable
            }
        }
        $path = strtr($template, ['{$name}' => $name, '{$vendor}' => $vendor, '{$type}' => $type]);

        return str_starts_with($path, '/') ? $path : rtrim($baseDir, '/') . '/' . $path;
    }

    private static function isOneFolderName(string $name): bool
    {
        return preg_match('#[/\\\\\0]#', $name) !== 1 && $name !== '.' && $name !== '..';
    }

    /** A relative path of plain segments: no backslash, NUL, empty, "." or ".." segment. */
    private static function isContainedPath(string $name): bool
    {
        if (preg_match('#[\\\\\0]#', $name) === 1) {
            return false;
        }
        foreach (explode('/', $name) as $segment) {
            if (in_array($segment, ['', '.', '..'], true)) {
                return false;
            }
        }

        return true;
    }
}
