<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Infrastructure;

use Brain\Monkey;
use Loopress\Blocks\Infrastructure\BlocksDirectory;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Infrastructure\OpcacheInvalidator;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

class OpcacheInvalidatorTest extends TestCase
{
    private string $tmpDir;

    /** @var list<string> */
    private array $invalidated = [];

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();

        $this->tmpDir = sys_get_temp_dir() . '/loopress-opcache-test-' . uniqid();
        mkdir($this->tmpDir, 0755, true);
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }
        if (!defined('ABSPATH')) {
            define('ABSPATH', $this->tmpDir . '/');
        }

        $this->record(true);
    }

    protected function tearDown(): void
    {
        OpcacheInvalidator::recordWith(null);
        (new Filesystem())->remove([WP_CONTENT_DIR . '/loopress', $this->tmpDir]);
        Monkey\tearDown();
        parent::tearDown();
    }

    private function record(bool $enabled): void
    {
        OpcacheInvalidator::recordWith(function (string $path): void {
            $this->invalidated[] = $path;
        }, $enabled);
    }

    /** @return list<string> */
    private function paths(): array
    {
        return $this->invalidated;
    }

    public function test_file_forces_the_invalidation_of_a_php_file(): void
    {
        OpcacheInvalidator::file('/x/hook.php');

        $this->assertSame(['/x/hook.php'], $this->invalidated);
    }

    public function test_file_skips_a_non_php_file(): void
    {
        OpcacheInvalidator::file('/x/block.json');

        $this->assertSame([], $this->invalidated);
    }

    public function test_file_does_nothing_when_opcache_is_off(): void
    {
        $this->record(false);

        OpcacheInvalidator::file('/x/hook.php');

        $this->assertSame([], $this->invalidated);
    }

    public function test_a_hook_write_is_invalidated(): void
    {
        (new HooksDirectory())->write('mine', '<?php // v1');

        $this->assertSame([WP_CONTENT_DIR . '/loopress/hooks/mine.php'], $this->paths());
    }

    public function test_a_hook_delete_is_invalidated(): void
    {
        $dir = new HooksDirectory();
        $dir->write('mine', '<?php // v1');
        $this->invalidated = [];

        $dir->delete('mine');

        $this->assertSame([WP_CONTENT_DIR . '/loopress/hooks/mine.php'], $this->paths());
    }

    public function test_a_batch_swap_invalidates_the_replaced_and_the_new_files(): void
    {
        $dir = new HooksDirectory();
        $dir->write('old', '<?php // old');
        $dir->write('kept', '<?php // v1');
        $this->invalidated = [];

        $dir->beginBatch();
        $dir->stageDelete('old');
        $dir->stageWrite('kept', '<?php // v2');
        $dir->commitBatch();

        $base = WP_CONTENT_DIR . '/loopress/hooks/';
        $this->assertContains($base . 'old.php', $this->paths(), 'a pruned file leaves the cache');
        $this->assertContains($base . 'kept.php', $this->paths());
    }

    public function test_a_block_write_and_delete_are_invalidated(): void
    {
        $blocks = new BlocksDirectory();
        $blocks->write('hero', ['block.json' => '{}', 'render.php' => '<p>1</p>']);
        $this->invalidated = [];

        $blocks->write('hero', ['block.json' => '{}', 'render.php' => '<p>2</p>']);
        $this->assertContains($blocks->blockPath('hero') . 'render.php', $this->paths(), 'replace');

        $this->invalidated = [];
        $blocks->delete('hero');
        $this->assertContains($blocks->blockPath('hero') . 'render.php', $this->paths(), 'delete');
    }
}
