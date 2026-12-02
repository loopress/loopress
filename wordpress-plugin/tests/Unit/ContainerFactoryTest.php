<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

use Loopress\ContainerFactory;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

class ContainerFactoryTest extends TestCase
{
    private string $base;

    protected function setUp(): void
    {
        parent::setUp();
        $this->base = sys_get_temp_dir() . '/loopress-container-cache-' . uniqid();
        mkdir($this->base, 0777, true); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_mkdir
    }

    protected function tearDown(): void
    {
        (new Filesystem())->remove($this->base);
        parent::tearDown();
    }

    public function test_the_compiled_container_lives_in_a_folder_of_its_version(): void
    {
        $this->assertSame($this->base . '/2026.5.0', ContainerFactory::prepareCacheDir($this->base, '2026.5.0'));
    }

    public function test_the_first_boot_of_a_version_prunes_older_versions_and_the_unversioned_file(): void
    {
        $this->compiled('2026.4.0');
        file_put_contents($this->base . '/CompiledContainer.php', '<?php'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents

        ContainerFactory::prepareCacheDir($this->base, '2026.5.0');

        $this->assertSame([], glob($this->base . '/*'));
    }

    public function test_a_version_already_compiled_prunes_nothing(): void
    {
        $this->compiled('2026.4.0');
        $this->compiled('2026.5.0');

        ContainerFactory::prepareCacheDir($this->base, '2026.5.0');

        $this->assertDirectoryExists($this->base . '/2026.4.0');
        $this->assertFileExists($this->base . '/2026.5.0/' . ContainerFactory::COMPILED_CLASS . '.php');
    }

    public function test_a_missing_base_folder_is_not_an_error(): void
    {
        $this->assertSame($this->base . '/missing/dev', ContainerFactory::prepareCacheDir($this->base . '/missing', 'dev'));
    }

    private function compiled(string $version): void
    {
        mkdir($this->base . '/' . $version); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_mkdir
        file_put_contents($this->base . '/' . $version . '/' . ContainerFactory::COMPILED_CLASS . '.php', '<?php'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents
    }
}
