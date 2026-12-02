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
            $composer->getInstallationManager()->addInstaller(new WordPressPackageInstaller($this->getIO(), $composer));
            $composer->getInstallationManager()->addInstaller(new ComposerPluginRefusal($this->getIO(), $composer));
        }

        return $composer;
    }
}
