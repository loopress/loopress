<?php

declare(strict_types=1);

namespace Loopress\Dependencies\Infrastructure;

use Composer\Composer;
use Composer\Console\Application;

/**
 * Composer's console application with Loopress' WordPress installer registered on every
 * Composer instance it creates. Commands recreate the instance (require resets it after writing
 * composer.json), and they all go through getComposer(), so this is the one place to hook.
 */
final class LoopressComposerApplication extends Application
{
    private ?Composer $decorated = null;

    public function getComposer(bool $required = true, ?bool $disablePlugins = null, ?bool $disableScripts = null): ?Composer
    {
        $composer = parent::getComposer($required, $disablePlugins, $disableScripts);
        if ($composer === null) {
            return null;
        }

        if ($composer !== $this->decorated) {
            $this->decorated = $composer;
            $manager = $composer->getInstallationManager();
            $manager->addInstaller(new WordPressPackageInstaller($this->getIO(), $composer));
            $manager->addInstaller(new ComposerPluginRefusal($this->getIO(), $composer));
            $this->reloadLocalRepository($composer);
        }

        return $composer;
    }

    /**
     * Composer's Factory drops from the installed repository every package it thinks is not on
     * disk, before this class can register its installers: a WordPress.org plugin was looked for
     * under vendor/, found missing and forgotten, so the next run never uninstalled its folder.
     * Read installed.json again and drop only what is really missing, now that each package's
     * install path is the right one.
     */
    private function reloadLocalRepository(Composer $composer): void
    {
        $repository = $composer->getRepositoryManager()->getLocalRepository();
        $repository->reload();

        $manager = $composer->getInstallationManager();
        foreach ($repository->getPackages() as $package) {
            if (!$manager->isPackageInstalled($repository, $package)) {
                $repository->removePackage($package);
            }
        }
    }
}
