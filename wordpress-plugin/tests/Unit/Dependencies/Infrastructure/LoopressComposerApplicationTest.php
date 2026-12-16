<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies\Infrastructure;

use Composer\Package\BasePackage;
use Loopress\Dependencies\Infrastructure\LoopressComposerApplication;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

// Composer's Factory forgets every installed package it can't find on disk before this
// application registers WordPressPackageInstaller: a plugin was looked for under vendor/, then
// never uninstalled. The installed repository must keep what is in its installer-paths folder.
class LoopressComposerApplicationTest extends TestCase
{
    private string $root;
    private string $previousCwd;
    private string|false $previousHome;

    protected function setUp(): void
    {
        parent::setUp();
        $this->root         = sys_get_temp_dir() . '/loopress-app-' . uniqid();
        $this->previousCwd  = (string) getcwd();
        $this->previousHome = getenv('COMPOSER_HOME');
        mkdir($this->root . '/loopress/vendor/composer', 0777, true);
        $this->root = (string) realpath($this->root);
        putenv('COMPOSER_HOME=' . $this->root . '/.home');

        file_put_contents($this->root . '/loopress/composer.json', (string) json_encode([
            'name'  => 'loopress/site-dependencies',
            'extra' => ['installer-paths' => ['../plugins/{$name}/' => ['type:wordpress-plugin']]],
        ]));
        file_put_contents($this->root . '/loopress/vendor/composer/installed.json', (string) json_encode([
            'packages' => [
                ['name' => 'wpackagist-plugin/kept', 'version' => '1.0.0', 'type' => 'wordpress-plugin'],
                ['name' => 'wpackagist-plugin/deleted', 'version' => '1.0.0', 'type' => 'wordpress-plugin'],
            ],
            'dev'      => true,
            'dev-package-names' => [],
        ]));
        mkdir($this->root . '/plugins/kept', 0777, true);
        chdir($this->root . '/loopress');
    }

    protected function tearDown(): void
    {
        chdir($this->previousCwd);
        putenv($this->previousHome === false ? 'COMPOSER_HOME' : 'COMPOSER_HOME=' . $this->previousHome);
        (new Filesystem())->remove($this->root);
        parent::tearDown();
    }

    public function test_the_installed_repository_keeps_a_plugin_whose_folder_is_in_installer_paths(): void
    {
        $composer = (new LoopressComposerApplication())->getComposer(true, true, true);

        $names = array_map(
            static fn (BasePackage $package): string => $package->getName(),
            $composer->getRepositoryManager()->getLocalRepository()->getPackages(),
        );

        // A plugin whose folder is really gone is still forgotten, as Composer does, so it is reinstalled.
        $this->assertSame(['wpackagist-plugin/kept'], array_values($names));
    }
}
