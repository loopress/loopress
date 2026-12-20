<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies\Infrastructure;

use Loopress\Dependencies\Infrastructure\LeftoverFolders;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

class LeftoverFoldersTest extends TestCase
{
    private const array JSON = [
        'config' => ['vendor-dir' => 'vendor'],
        'extra'  => [
            'installer-paths' => [
                '../plugins/{$name}/' => ['type:wordpress-plugin'],
                '../themes/{$name}/'  => ['type:wordpress-theme'],
            ],
        ],
    ];

    private string $root;
    private string $project;

    protected function setUp(): void
    {
        parent::setUp();
        $this->root    = sys_get_temp_dir() . '/loopress-leftover-' . uniqid();
        $this->project = $this->root . '/loopress';
        mkdir($this->project, 0777, true);
        // The folders are reported resolved (macOS: /tmp is /private/tmp).
        $this->root    = (string) realpath($this->root);
        $this->project = $this->root . '/loopress';
    }

    protected function tearDown(): void
    {
        (new Filesystem())->remove($this->root);
        parent::tearDown();
    }

    public function test_it_lists_the_removed_plugins_themes_and_libraries_still_on_disk(): void
    {
        mkdir($this->root . '/plugins/classic-editor', 0777, true);
        mkdir($this->root . '/themes/twentytwenty', 0777, true);
        mkdir($this->project . '/vendor/monolog/monolog', 0777, true);
        $lock = $this->lock([
            ['name' => 'wpackagist-plugin/classic-editor', 'type' => 'wordpress-plugin'],
            ['name' => 'wpackagist-theme/twentytwenty', 'type' => 'wordpress-theme'],
            ['name' => 'monolog/monolog', 'type' => 'library'],
        ]);

        $left = LeftoverFolders::find(
            $lock,
            ['wpackagist-plugin/classic-editor', 'wpackagist-theme/twentytwenty', 'monolog/monolog'],
            self::JSON,
            $this->project,
        );

        $this->assertSame([
            'wpackagist-plugin/classic-editor' => $this->root . '/plugins/classic-editor',
            'wpackagist-theme/twentytwenty'    => $this->root . '/themes/twentytwenty',
            'monolog/monolog'                  => $this->project . '/vendor/monolog/monolog',
        ], $left);
    }

    public function test_it_is_empty_when_every_removed_folder_is_gone(): void
    {
        $lock = $this->lock([
            ['name' => 'wpackagist-plugin/classic-editor', 'type' => 'wordpress-plugin'],
            ['name' => 'composer/installers', 'type' => 'composer-plugin'],
        ]);

        $this->assertSame([], LeftoverFolders::find($lock, ['wpackagist-plugin/classic-editor', 'composer/installers'], self::JSON, $this->project));
    }

    public function test_it_only_checks_the_packages_the_run_removed(): void
    {
        mkdir($this->root . '/plugins/kept', 0777, true);
        $lock = $this->lock([
            ['name' => 'wpackagist-plugin/kept', 'type' => 'wordpress-plugin'],
            ['name' => 'wpackagist-plugin/gone', 'type' => 'wordpress-plugin'],
        ]);

        $this->assertSame([], LeftoverFolders::find($lock, ['wpackagist-plugin/gone'], self::JSON, $this->project));
    }

    public function test_a_package_can_name_its_own_folder(): void
    {
        mkdir($this->root . '/plugins/custom-name', 0777, true);
        $lock = $this->lock([
            ['name' => 'acme/plugin', 'type' => 'wordpress-plugin', 'extra' => ['installer-name' => 'custom-name']],
        ]);

        $this->assertSame(
            ['acme/plugin' => $this->root . '/plugins/custom-name'],
            LeftoverFolders::find($lock, ['acme/plugin'], self::JSON, $this->project),
        );
    }

    /** @param list<array<string, mixed>> $packages */
    private function lock(array $packages): string
    {
        return (string) json_encode(['packages' => $packages, 'packages-dev' => []]);
    }
}
