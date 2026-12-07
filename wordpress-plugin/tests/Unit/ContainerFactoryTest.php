<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

use DI\ContainerBuilder;
use Loopress\Contract\FeatureProvider;
use Loopress\ContainerFactory;
use Loopress\Plugin;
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

        // Only the anti-listing index.php written after the prune is left.
        $this->assertSame([$this->base . '/index.php'], glob($this->base . '/*'));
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

    public function test_each_edition_compiles_its_definitions_into_its_own_folder(): void
    {
        $this->assertContains('Dependencies', $this->fullFeatures());
        $light = Plugin::definitions();
        $full  = $light;
        foreach ($this->fullFeatures() as $feature) {
            /** @var class-string<FeatureProvider> $class */
            $class = "\\Loopress\\{$feature}\\Feature";
            $full  = array_merge($full, $class::definitions());
        }

        $lightDir = $this->base . '/' . ContainerFactory::cacheKey($light, '2026.9.0');
        $fullDir  = $this->base . '/' . ContainerFactory::cacheKey($full, '2026.9.0');
        $this->assertNotSame($lightDir, $fullDir);

        // One class name per edition: both are declared in this same PHP process.
        foreach (['Light' => [$lightDir, $light], 'Full' => [$fullDir, $full]] as $edition => [$dir, $definitions]) {
            $builder = new ContainerBuilder();
            $builder->addDefinitions($definitions);
            $builder->enableCompilation($dir, ContainerFactory::COMPILED_CLASS . $edition);
            $builder->build();

            $this->assertFileExists($dir . '/' . ContainerFactory::COMPILED_CLASS . $edition . '.php');
        }
    }

    public function test_the_cache_key_ignores_the_order_of_the_definitions(): void
    {
        $this->assertSame(
            ContainerFactory::cacheKey(['a' => 1, 'b' => 2], '1.0.0'),
            ContainerFactory::cacheKey(['b' => 2, 'a' => 1], '1.0.0'),
        );
    }

    public function test_the_first_boot_of_a_version_guards_the_cache_folder(): void
    {
        ContainerFactory::prepareCacheDir($this->base, '2026.5.0');

        $this->assertFileExists($this->base . '/index.php');
        $this->assertStringContainsString('Require all denied', (string) file_get_contents($this->base . '/.htaccess')); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents
    }

    /**
     * The Full feature list of loopress.php, read from its foreach like scripts/build-flavor.cjs
     * does, so a feature added there is compiled here too.
     *
     * @return list<string>
     */
    private function fullFeatures(): array
    {
        $entry = (string) file_get_contents(dirname(__DIR__, 2) . '/loopress.php'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents
        preg_match('/foreach\s*\(\[([^\]]*)\]\s*as \$loopressFullFeature\)/', $entry, $list);
        preg_match_all("/'([^']+)'/", $list[1] ?? '', $names);

        return $names[1];
    }

    private function compiled(string $version): void
    {
        mkdir($this->base . '/' . $version); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_mkdir
        file_put_contents($this->base . '/' . $version . '/' . ContainerFactory::COMPILED_CLASS . '.php', '<?php'); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents
    }
}
