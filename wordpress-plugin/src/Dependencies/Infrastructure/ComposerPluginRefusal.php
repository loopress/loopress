<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Infrastructure;

use Composer\Installer\LibraryInstaller;
use Loopress\Dependencies\Exception\ComposerPluginRefusedException;
use Composer\Package\PackageInterface;
use Composer\Repository\InstalledRepositoryInterface;
use React\Promise\PromiseInterface;

/**
 * Composer runs with --no-plugins, so it no longer checks allow-plugins itself: a package of type
 * composer-plugin would install as an inert library, silently. Refuse it instead, like Composer
 * refused a plugin missing from allow-plugins. composer/installers is the one exception: WordPress.org
 * plugins on WPackagist depend on it, so it is pulled in transitively and installs inert: Loopress' own WordPressPackageInstaller does its job.
 */
final class ComposerPluginRefusal extends LibraryInstaller
{
    public const array ALLOWED = ['composer/installers'];

    public function supports(string $packageType): bool
    {
        return $packageType === 'composer-plugin' || $packageType === 'composer-installer';
    }

    // Downloads run for the whole batch before any package is installed, so refusing here leaves
    // nothing half-applied on the site (install() and update() only guard any other path in).
    public function download(PackageInterface $package, ?PackageInterface $prevPackage = null): ?PromiseInterface
    {
        $this->refuse($package);

        return parent::download($package, $prevPackage);
    }

    public function install(InstalledRepositoryInterface $repo, PackageInterface $package): ?PromiseInterface
    {
        $this->refuse($package);

        return parent::install($repo, $package);
    }

    public function update(InstalledRepositoryInterface $repo, PackageInterface $initial, PackageInterface $target): ?PromiseInterface
    {
        $this->refuse($target);

        return parent::update($repo, $initial, $target);
    }

    private function refuse(PackageInterface $package): void
    {
        $name = $package->getPrettyName();
        if (in_array($name, self::ALLOWED, true)) {
            return;
        }

        // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Composer output, not HTML.
        throw new ComposerPluginRefusedException(
            "{$name} contains a Composer plugin which is blocked on the server: Loopress never runs Composer plugins, "
            . "only composer/installers is in its allow-plugins config. Remove {$name} from composer.json.",
        );
        // phpcs:enable
    }
}
