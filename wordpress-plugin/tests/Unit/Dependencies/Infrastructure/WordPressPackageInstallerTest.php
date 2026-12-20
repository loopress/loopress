<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies\Infrastructure;

use Composer\Composer;
use Composer\Downloader\DownloadManager;
use Composer\Factory;
use Composer\IO\NullIO;
use Composer\Package\Package;
use Composer\Repository\InstalledArrayRepository;
use Loopress\Dependencies\Exception\ComposerPluginRefusedException;
use Loopress\Dependencies\Exception\InvalidInstallerNameException;
use Loopress\Dependencies\Infrastructure\ComposerPluginRefusal;
use Loopress\Dependencies\Infrastructure\WordPressPackageInstaller;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

// Composer runs with --no-plugins on the server: these two installers replace what
// composer/installers and Composer's own allow-plugins check used to do.
class WordPressPackageInstallerTest extends TestCase
{
    private string $dir;
    private string $previousCwd;
    private string|false $previousHome;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir          = sys_get_temp_dir() . '/loopress-wp-installer-' . uniqid();
        $this->previousCwd  = (string) getcwd();
        $this->previousHome = getenv('COMPOSER_HOME');
        mkdir($this->dir, 0777, true);
        // Composer builds paths from getcwd(), which resolves symlinks (macOS: /tmp is /private/tmp).
        $this->dir = (string) realpath($this->dir);
        putenv('COMPOSER_HOME=' . $this->dir . '/.home');
        chdir($this->dir);
    }

    protected function tearDown(): void
    {
        chdir($this->previousCwd);
        putenv($this->previousHome === false ? 'COMPOSER_HOME' : 'COMPOSER_HOME=' . $this->previousHome);
        (new Filesystem())->remove($this->dir);
        parent::tearDown();
    }

    public function test_it_handles_the_three_wordpress_types_only(): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer([]));

        $this->assertTrue($installer->supports('wordpress-plugin'));
        $this->assertTrue($installer->supports('wordpress-theme'));
        $this->assertTrue($installer->supports('wordpress-muplugin'));
        $this->assertFalse($installer->supports('library'));
        $this->assertFalse($installer->supports('wordpress-dropin'));
    }

    public function test_plugins_themes_and_muplugins_land_where_installer_paths_says(): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer([
            '../plugins/{$name}/'    => ['type:wordpress-plugin'],
            '../themes/{$name}/'     => ['type:wordpress-theme'],
            '../mu-plugins/{$name}/' => ['type:wordpress-muplugin'],
        ]));

        $this->assertSame($this->dir . '/../plugins/hello-dolly/', $installer->getInstallPath($this->package('wpackagist-plugin/hello-dolly', 'wordpress-plugin')));
        $this->assertSame($this->dir . '/../themes/twentytwenty/', $installer->getInstallPath($this->package('wpackagist-theme/twentytwenty', 'wordpress-theme')));
        $this->assertSame($this->dir . '/../mu-plugins/guard/', $installer->getInstallPath($this->package('acme/guard', 'wordpress-muplugin')));
    }

    public function test_a_package_name_matcher_wins_over_the_type_and_fills_vendor(): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer([
            'custom/{$vendor}-{$name}/' => ['acme/special'],
            '../plugins/{$name}/'       => ['type:wordpress-plugin'],
        ]));

        $this->assertSame($this->dir . '/custom/acme-special/', $installer->getInstallPath($this->package('acme/special', 'wordpress-plugin')));
        $this->assertSame($this->dir . '/../plugins/other/', $installer->getInstallPath($this->package('acme/other', 'wordpress-plugin')));
    }

    public function test_a_vendor_matcher_matches_every_package_of_that_vendor(): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer([
            'custom/{$name}/'     => ['vendor:acme'],
            '../plugins/{$name}/' => ['type:wordpress-plugin'],
        ]));

        $this->assertSame($this->dir . '/custom/guard/', $installer->getInstallPath($this->package('acme/guard', 'wordpress-plugin')));
        $this->assertSame($this->dir . '/../plugins/guard/', $installer->getInstallPath($this->package('other/guard', 'wordpress-plugin')));
    }

    public function test_installer_name_replaces_the_package_name_in_the_path(): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer(['../plugins/{$name}/' => ['type:wordpress-plugin']]));
        $package   = $this->package('acme/plugin-pro', 'wordpress-plugin');
        $package->setExtra(['installer-name' => 'plugin']);

        $this->assertSame($this->dir . '/../plugins/plugin/', $installer->getInstallPath($package));
    }

    /** @return array<string, array{string}> */
    public static function invalidInstallerNames(): array
    {
        return [
            'traversal'  => ['../../x'],
            'subfolder'  => ['a/b'],
            'backslash'  => ['a\\b'],
            'parent'     => ['..'],
            'current'    => ['.'],
            'absolute'   => ['/etc'],
            'nul byte'   => ["plugin\0x"],
        ];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('invalidInstallerNames')]
    public function test_an_installer_name_that_is_not_one_folder_is_refused(string $installerName): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer(['../plugins/{$name}/' => ['type:wordpress-plugin']]));
        $package   = $this->package('acme/evil', 'wordpress-plugin');
        $package->setExtra(['installer-name' => $installerName]);

        $this->expectException(InvalidInstallerNameException::class);
        $this->expectExceptionMessageMatches('/^acme\/evil sets an invalid extra\.installer-name/');

        $installer->getInstallPath($package);
    }

    public function test_an_installed_package_with_a_contained_legacy_installer_name_is_still_resolved(): void
    {
        $composer = $this->composer(['../plugins/{$name}/' => ['type:wordpress-plugin']]);
        $package  = $this->package('acme/legacy', 'wordpress-plugin');
        $package->setExtra(['installer-name' => 'a/b']);
        $composer->getRepositoryManager()->getLocalRepository()->addPackage(clone $package);

        $installer = new WordPressPackageInstaller(new NullIO(), $composer);

        $this->assertSame($this->dir . '/../plugins/a/b/', $installer->getInstallPath($package));
    }

    public function test_an_installed_package_escaping_its_folder_is_still_refused(): void
    {
        $composer = $this->composer(['../plugins/{$name}/' => ['type:wordpress-plugin']]);
        $package  = $this->package('acme/evil', 'wordpress-plugin');
        $package->setExtra(['installer-name' => '../../x']);
        $composer->getRepositoryManager()->getLocalRepository()->addPackage(clone $package);

        $this->expectException(InvalidInstallerNameException::class);

        (new WordPressPackageInstaller(new NullIO(), $composer))->getInstallPath($package);
    }

    public function test_no_matching_path_falls_back_to_vendor(): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer(['../themes/{$name}/' => ['type:wordpress-theme']]));

        $this->assertSame($this->dir . '/vendor/acme/lonely', $installer->getInstallPath($this->package('acme/lonely', 'wordpress-plugin')));
    }

    public function test_an_absolute_template_is_kept_as_is(): void
    {
        $installer = new WordPressPackageInstaller(new NullIO(), $this->composer(['/srv/site/plugins/{$name}/' => ['type:wordpress-plugin']]));

        $this->assertSame('/srv/site/plugins/akismet/', $installer->getInstallPath($this->package('wpackagist-plugin/akismet', 'wordpress-plugin')));
    }

    public function test_the_refusal_handles_composer_plugin_types(): void
    {
        $refusal = new ComposerPluginRefusal(new NullIO(), $this->composer([]));

        $this->assertTrue($refusal->supports('composer-plugin'));
        $this->assertTrue($refusal->supports('composer-installer'));
        $this->assertFalse($refusal->supports('library'));
    }

    public function test_another_composer_plugin_is_refused_before_it_is_downloaded(): void
    {
        $composer  = $this->composer([]);
        $downloads = $this->createMock(DownloadManager::class);
        $downloads->expects($this->never())->method('download');
        $composer->setDownloadManager($downloads);
        $refusal = new ComposerPluginRefusal(new NullIO(), $composer);

        $this->expectException(ComposerPluginRefusedException::class);
        $this->expectExceptionMessageMatches('/phpstan\/extension-installer contains a Composer plugin which is blocked[\s\S]*allow-plugins config/');

        $refusal->download($this->package('phpstan/extension-installer', 'composer-plugin'));
    }

    public function test_another_composer_plugin_is_refused_on_install(): void
    {
        $refusal = new ComposerPluginRefusal(new NullIO(), $this->composer([]));

        $this->expectException(ComposerPluginRefusedException::class);

        $refusal->install(new InstalledArrayRepository(), $this->package('phpstan/extension-installer', 'composer-plugin'));
    }

    public function test_an_update_to_another_composer_plugin_is_refused(): void
    {
        $refusal = new ComposerPluginRefusal(new NullIO(), $this->composer([]));
        $initial = $this->package('phpstan/extension-installer', 'composer-plugin');

        $this->expectException(ComposerPluginRefusedException::class);

        $refusal->update(new InstalledArrayRepository([$initial]), $initial, $this->package('phpstan/extension-installer', 'composer-plugin', '2.0.0'));
    }

    public function test_composer_installers_is_allowed_and_installs_as_an_inert_library(): void
    {
        $composer  = $this->composer([]);
        $downloads = $this->createMock(DownloadManager::class);
        $downloads->expects($this->once())->method('download')->willReturn(\React\Promise\resolve(null));
        $composer->setDownloadManager($downloads);
        $refusal = new ComposerPluginRefusal(new NullIO(), $composer);
        $package = $this->package('composer/installers', 'composer-plugin');

        $this->assertInstanceOf(\React\Promise\PromiseInterface::class, $refusal->download($package));
        $this->assertSame($this->dir . '/vendor/composer/installers', $refusal->getInstallPath($package));
    }

    /** @param array<string, list<string>> $installerPaths */
    private function composer(array $installerPaths): Composer
    {
        $json = ['name' => 'loopress/test', 'require' => new \stdClass()];
        if ($installerPaths !== []) {
            $json['extra'] = ['installer-paths' => $installerPaths];
        }
        file_put_contents($this->dir . '/composer.json', (string) json_encode($json));

        return Factory::create(new NullIO(), $this->dir . '/composer.json', true);
    }

    private function package(string $name, string $type, string $version = '1.0.0'): Package
    {
        $package = new Package($name, $version . '.0', $version);
        $package->setType($type);

        return $package;
    }
}
