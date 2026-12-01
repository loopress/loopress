<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Infrastructure;

use Composer\Installer\LibraryInstaller;
use Composer\Package\PackageInterface;
use Composer\Repository\InstalledRepositoryInterface;
use React\Promise\PromiseInterface;

/**
 * Composer runs with --no-plugins, so it no longer checks allow-plugins itself: a package of type
 * composer-plugin would install as an inert library, silently. Refuse it instead, like Composer
 * refused a plugin missing from allow-plugins. composer/installers, which older scaffolds still
 * require, installs inert: Loopress' own WordPressPackageInstaller does its job.
 */
final class ComposerPluginRefusal extends LibraryInstaller
{
    public const ALLOWED = ['composer/installers'];

    public function supports(string $packageType): bool
    {
        return $packageType === 'composer-plugin' || $packageType === 'composer-installer';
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
        throw new \RuntimeException(
            "{$name} contains a Composer plugin which is blocked on the server: Loopress never runs Composer plugins, "
            . "only composer/installers is in its allow-plugins config. Remove {$name} from composer.json.",
        );
        // phpcs:enable
    }
}
