<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies\Service;

use Composer\Autoload\ClassLoader;
use Loopress\Dependencies\Service\LibraryCollisionDetector;
use PHPUnit\Framework\TestCase;

class LibraryCollisionDetectorTest extends TestCase
{
    private string $root;
    private string $namespace;

    /** @var list<ClassLoader> */
    private array $autoloaders = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->root      = sys_get_temp_dir() . '/loopress-collision-' . bin2hex(random_bytes(6));
        // Each test declares its own classes: PHP cannot undeclare them between tests.
        $this->namespace = 'LoopressCollisionTest' . bin2hex(random_bytes(6));
        mkdir($this->root . '/wp-content/plugins', 0777, true);
    }

    protected function tearDown(): void
    {
        foreach ($this->autoloaders as $autoloader) {
            $autoloader->unregister();
        }
        $this->removeDir($this->root);
        parent::tearDown();
    }

    public function test_nothing_reported_when_the_site_copy_serves_the_library(): void
    {
        $vendor = $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $this->vendor('wp-content/plugins/other/vendor', '6.5.8');
        $this->registerAutoloader($vendor);

        self::assertSame([], $this->detect());
    }

    public function test_reports_a_class_already_declared_by_another_plugin(): void
    {
        $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $other = $this->vendor('wp-content/plugins/other/vendor', '6.5.8');
        require_once $other . '/acme/http/src/Client.php';

        $collisions = $this->detect();

        self::assertSame([[
            'package'      => 'acme/http',
            'version'      => '7.9.2',
            'class'        => $this->namespace . '\\Client',
            'file'         => 'wp-content/plugins/other/vendor/acme/http/src/Client.php',
            'owner'        => 'plugin "Other Plugin"',
            'ownerVersion' => '6.5.8',
        ],], $collisions);
    }

    public function test_reports_a_class_another_autoloader_answers_first(): void
    {
        $ours  = $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $other = $this->vendor('wp-content/plugins/other/vendor', '6.5.8');
        $this->registerAutoloader($ours);
        $this->registerAutoloader($other);

        $collisions = $this->detect();

        // Looked up, never loaded: loading a class only to check it can throw or fatal.
        self::assertFalse(class_exists($this->namespace . '\\Client', false));
        self::assertCount(1, $collisions);
        self::assertSame($this->namespace . '\\Client', $collisions[0]['class']);
        self::assertSame('plugin "Other Plugin"', $collisions[0]['owner']);
    }

    public function test_probes_past_a_class_only_the_site_copy_has(): void
    {
        $ours  = $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $other = $this->vendor('wp-content/plugins/other/vendor', '6.5.8');
        // Sorted before Client: a class of the newer version alone, served by ours whatever the order.
        file_put_contents($ours . '/acme/http/src/Alpha.php', "<?php\nnamespace {$this->namespace};\nfinal class Alpha {}\n");
        $this->registerAutoloader($ours);
        $this->registerAutoloader($other);

        $collisions = $this->detect();

        self::assertSame($this->namespace . '\\Client', $collisions[0]['class'] ?? null);
    }

    public function test_nothing_reported_when_the_site_copy_answers_first(): void
    {
        $ours  = $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $other = $this->vendor('wp-content/plugins/other/vendor', '6.5.8');
        $this->registerAutoloader($other);
        $this->registerAutoloader($ours);

        self::assertSame([], $this->detect());
    }

    public function test_ignores_a_class_of_the_namespace_the_package_does_not_supply(): void
    {
        $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $other = $this->vendor('wp-content/plugins/other/vendor', '6.5.8');
        // Same prefix, another package: acme/http has no Extra class.
        file_put_contents($other . '/acme/http/src/Extra.php', "<?php\nnamespace {$this->namespace};\nfinal class Extra {}\n");
        require_once $other . '/acme/http/src/Extra.php';

        self::assertSame([], $this->detect());
    }

    public function test_ignores_a_class_already_declared_from_the_site_copy(): void
    {
        $ours  = $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $other = $this->vendor('wp-content/plugins/other/vendor', '6.5.8');
        $this->registerAutoloader($ours);
        self::assertTrue(class_exists($this->namespace . '\\Client'));
        // Registered in front afterwards: too late, the class is ours for the whole request.
        $this->registerAutoloader($other);

        self::assertSame([], $this->detect());
    }

    public function test_falls_back_to_the_folder_name_and_an_unknown_version(): void
    {
        $this->vendor('wp-content/loopress/vendor', '7.9.2');
        $other = $this->vendor('wp-content/plugins/bundled/lib', '6.5.8');
        unlink($other . '/composer/installed.json');
        require_once $other . '/acme/http/src/Client.php';

        $collisions = $this->detect(static fn(): ?string => null);

        self::assertSame('plugin "bundled"', $collisions[0]['owner']);
        self::assertNull($collisions[0]['ownerVersion']);
    }

    public function test_ignores_packages_without_a_namespace_and_a_missing_vendor(): void
    {
        $vendor = $this->root . '/wp-content/loopress/vendor';
        mkdir($vendor . '/composer', 0777, true);
        file_put_contents($vendor . '/composer/installed.json', (string) json_encode(['packages' => [
            ['name' => 'acme/functions', 'version' => '1.0.0', 'autoload' => ['files' => ['functions.php']]],
            ['name' => 'acme/fallback', 'version' => '1.0.0', 'autoload' => ['psr-4' => ['' => 'src/']]],
        ],]));

        self::assertSame([], $this->detect());
        self::assertSame([], (new LibraryCollisionDetector())->detect($this->root . '/missing', $this->root . '/wp-content/plugins', static fn(): ?string => null));
    }

    /**
     * @param (callable(string): ?string)|null $pluginName
     * @return list<array{package: string, version: string, class: string, file: string, owner: string, ownerVersion: ?string}>
     */
    private function detect(?callable $pluginName = null): array
    {
        return (new LibraryCollisionDetector())->detect(
            $this->root . '/wp-content/loopress/vendor',
            $this->root . '/wp-content/plugins',
            $pluginName ?? static fn(string $slug): ?string => $slug === 'other' ? 'Other Plugin' : null,
        );
    }

    // A vendor/ holding acme/http at that version, its Client class under the test's namespace.
    private function vendor(string $relative, string $version): string
    {
        $vendor = $this->root . '/' . $relative;
        mkdir($vendor . '/acme/http/src', 0777, true);
        mkdir($vendor . '/composer', 0777, true);
        file_put_contents($vendor . '/acme/http/src/functions.php', "<?php\n");
        file_put_contents(
            $vendor . '/acme/http/src/Client.php',
            "<?php\nnamespace {$this->namespace};\nfinal class Client { const VERSION = '{$version}'; }\n",
        );
        file_put_contents($vendor . '/composer/installed.json', (string) json_encode(['packages' => [[
            'name'     => 'acme/http',
            'version'  => $version,
            'autoload' => ['psr-4' => [$this->namespace . '\\' => 'src/']],
        ],],]));

        return $vendor;
    }

    // A Composer autoloader for that vendor/, prepended as Composer registers it.
    private function registerAutoloader(string $vendor): void
    {
        $loader = new ClassLoader($vendor);
        $loader->addPsr4($this->namespace . '\\', $vendor . '/acme/http/src');
        $loader->register(true);
        $this->autoloaders[] = $loader;
    }

    private function removeDir(string $dir): void
    {
        $entries = scandir($dir);
        foreach ($entries === false ? [] : $entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $path = $dir . '/' . $entry;
            is_dir($path) ? $this->removeDir($path) : unlink($path);
        }
        rmdir($dir);
    }
}
