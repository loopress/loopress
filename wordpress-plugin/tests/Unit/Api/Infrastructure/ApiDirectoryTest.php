<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Api\Infrastructure;

use Brain\Monkey\Functions;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Shared\OpcacheInvalidator;
use Loopress\Tests\Stubs\FixtureException;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use Symfony\Component\Filesystem\Exception\IOException;
use Symfony\Component\Filesystem\Filesystem;

class ApiDirectoryTest extends BrainMonkeyTestCase
{
    private string $tmpDir;

    protected function setUp(): void
    {
        parent::setUp();

        // Default: filters are a passthrough, so maxFileBytes()/maxTotalBytes() return their
        // constants. The size-limit tests below override this.
        Functions\when('apply_filters')->alias(static fn (string $hook, mixed $value = null): mixed => $value);
        Functions\when('wp_cache_delete')->justReturn(true);

        $this->tmpDir = sys_get_temp_dir() . '/loopress-api-test-' . uniqid();
        mkdir($this->tmpDir, 0755, true);

        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }

        // The whole suite shares WP_CONTENT_DIR and runs in random order: start without what a test of
        // another class left there (loopress/logs/).
        $this->rrmdir(WP_CONTENT_DIR . '/loopress');
    }

    protected function tearDown(): void
    {
        $this->rrmdir(WP_CONTENT_DIR . '/loopress');
        $this->rrmdir($this->tmpDir);
        parent::tearDown();
    }

    private function rrmdir(string $dir): void
    {
        (new Filesystem())->remove($dir);
    }

    private function apiPath(): string
    {
        return WP_CONTENT_DIR . '/loopress/api/';
    }

    // ── ensureExists ─────────────────────────────────────────────────────────

    public function test_ensureExists_creates_the_directory(): void
    {
        $dir = new ApiDirectory();

        $this->assertDirectoryDoesNotExist($this->apiPath());
        $dir->ensureExists();
        $this->assertDirectoryExists($this->apiPath());
    }

    public function test_ensureExists_creates_an_empty_index_php(): void
    {
        $dir = new ApiDirectory();
        $dir->ensureExists();

        $this->assertFileExists($this->apiPath() . 'index.php');
    }

    public function test_ensureExists_does_not_overwrite_an_existing_index_php(): void
    {
        $dir = new ApiDirectory();
        $dir->ensureExists();
        file_put_contents($this->apiPath() . 'index.php', 'custom');

        $dir->ensureExists();

        $this->assertSame('custom', file_get_contents($this->apiPath() . 'index.php'));
    }

    // ── write / read ─────────────────────────────────────────────────────────

    public function test_write_then_read_round_trips_the_content(): void
    {
        $dir = new ApiDirectory();

        $dir->write('hello', "<?php\nfinal class Hello {}\n");

        $this->assertSame("<?php\nfinal class Hello {}\n", $dir->read('hello'));
    }

    public function test_write_creates_the_directory_if_missing(): void
    {
        $dir = new ApiDirectory();

        $dir->write('hello', '<?php');

        $this->assertFileExists($dir->filePath('hello'));
    }

    public function test_read_returns_null_for_a_missing_file(): void
    {
        $dir = new ApiDirectory();
        $dir->ensureExists();

        $this->assertNull($dir->read('missing'));
    }

    // ── size limits ──────────────────────────────────────────────────────────

    public function test_maxFileBytes_and_maxTotalBytes_default_to_the_constants(): void
    {
        $dir = new ApiDirectory();

        $this->assertSame(512 * 1024, $dir->maxFileBytes());
        $this->assertSame(8 * 1024 * 1024, $dir->maxTotalBytes());
    }

    public function test_maxFileBytes_is_filterable(): void
    {
        Functions\when('apply_filters')->alias(
            static fn (string $hook, mixed $value = null): mixed => $hook === 'loopress_max_file_bytes' ? 4096 : $value,
        );
        $dir = new ApiDirectory();

        $this->assertSame(4096, $dir->maxFileBytes());
    }

    public function test_fileSize_returns_the_byte_count_of_an_existing_file(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', 'abcde');

        $this->assertSame(5, $dir->fileSize('hello'));
    }

    public function test_fileSize_returns_null_for_a_missing_file(): void
    {
        $dir = new ApiDirectory();
        $dir->ensureExists();

        $this->assertNull($dir->fileSize('missing'));
    }

    // ── delete ───────────────────────────────────────────────────────────────

    public function test_delete_removes_an_existing_file_and_returns_true(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php');
        $this->assertTrue(is_file($dir->filePath('hello')));

        $this->assertTrue($dir->delete('hello'));
        $this->assertFalse(is_file($dir->filePath('hello')));
    }

    public function test_delete_returns_false_for_a_missing_file(): void
    {
        $dir = new ApiDirectory();
        $dir->ensureExists();

        $this->assertFalse($dir->delete('never-there'));
    }

    public function test_delete_removes_a_nested_file(): void
    {
        $dir = new ApiDirectory();
        $dir->write('invoice-pdf/[order_id]', '<?php');

        $this->assertTrue($dir->delete('invoice-pdf/[order_id]'));
        $this->assertSame([], $dir->listSlugs());
    }

    // ── listSlugs ────────────────────────────────────────────────────────────

    public function test_listSlugs_returns_empty_array_when_directory_missing(): void
    {
        $dir = new ApiDirectory();

        $this->assertSame([], $dir->listSlugs());
    }

    public function test_listSlugs_returns_php_filenames_without_extension(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php');
        $dir->write('hello-world', '<?php');

        $slugs = $dir->listSlugs();
        sort($slugs);

        $this->assertSame(['hello', 'hello-world'], $slugs);
    }

    public function test_listSlugs_ignores_index_php(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php');

        $this->assertSame(['hello'], $dir->listSlugs());
    }

    public function test_listSlugs_returns_a_relative_path_for_a_nested_file(): void
    {
        $dir = new ApiDirectory();
        $dir->write('invoice-pdf/[order_id]', '<?php');

        $this->assertSame(['invoice-pdf/[order_id]'], $dir->listSlugs());
    }

    public function test_listSlugs_returns_a_relative_path_for_multiple_dynamic_segments(): void
    {
        $dir = new ApiDirectory();
        $dir->write('orders/[order_id]/items/[item_id]', '<?php');

        $this->assertSame(['orders/[order_id]/items/[item_id]'], $dir->listSlugs());
    }

    public function test_listSlugs_mixes_top_level_and_nested_files(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php');
        $dir->write('invoice-pdf/[order_id]', '<?php');

        $slugs = $dir->listSlugs();
        sort($slugs);

        $this->assertSame(['hello', 'invoice-pdf/[order_id]'], $slugs);
    }

    // Only the root index.php is the anti-listing guard: a nested one is the route for its
    // directory (api/orders/index.php is /orders).
    public function test_listSlugs_includes_a_nested_index_php(): void
    {
        $dir = new ApiDirectory();
        $dir->write('orders/index', '<?php');

        $this->assertSame(['orders/index'], $dir->listSlugs());
    }

    public function test_routeSlug_drops_a_trailing_index_segment(): void
    {
        $this->assertSame('orders', ApiDirectory::routeSlug('orders/index'));
        $this->assertSame('orders/[order_id]', ApiDirectory::routeSlug('orders/[order_id]/index'));
        $this->assertSame('index-page', ApiDirectory::routeSlug('index-page'));
        $this->assertSame('orders/index-page', ApiDirectory::routeSlug('orders/index-page'));
    }

    // ── batch staging / atomic swap (#236) ─────────────────────────────────────

    private function stagingPath(): string
    {
        return WP_CONTENT_DIR . '/loopress/api.staging/';
    }

    public function test_beginBatch_creates_an_empty_staging_directory_with_an_index_php(): void
    {
        $dir = new ApiDirectory();

        $dir->beginBatch();

        $this->assertDirectoryExists($this->stagingPath());
        $this->assertFileExists($this->stagingPath() . 'index.php');
        $this->assertSame([], $dir->listStagedSlugs());
    }

    public function test_beginBatch_seeds_staging_with_a_copy_of_every_live_file(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php live content');

        $dir->beginBatch();

        $this->assertSame(['hello'], $dir->listStagedSlugs());
        $this->assertSame('<?php live content', $dir->readStaged('hello'));
        // A copy, not the same file: the live one must still be there and untouched.
        $this->assertSame('<?php live content', $dir->read('hello'));
    }

    public function test_beginBatch_discards_a_leftover_staging_directory_from_a_crashed_previous_batch(): void
    {
        $dir = new ApiDirectory();
        $dir->beginBatch();
        $dir->stageWrite('stray', '<?php from a batch that never committed');

        $dir->beginBatch();

        $this->assertSame([], $dir->listStagedSlugs());
    }

    public function test_stageWrite_writes_into_staging_only_never_the_live_directory(): void
    {
        $dir = new ApiDirectory();
        $dir->beginBatch();

        $dir->stageWrite('hello', '<?php staged content');

        $this->assertSame('<?php staged content', $dir->readStaged('hello'));
        $this->assertNull($dir->read('hello'));
    }

    public function test_stageDelete_removes_a_file_from_the_staged_batch_only(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php live content');
        $dir->beginBatch();

        $dir->stageDelete('hello');

        $this->assertNull($dir->readStaged('hello'));
        // Live is untouched until commitBatch() actually swaps.
        $this->assertSame('<?php live content', $dir->read('hello'));
    }

    public function test_stageDelete_is_a_no_op_for_a_slug_never_staged(): void
    {
        $dir = new ApiDirectory();
        $dir->beginBatch();

        $dir->stageDelete('never-there');

        $this->assertSame([], $dir->listStagedSlugs());
    }

    public function test_readStaged_returns_null_for_a_missing_slug(): void
    {
        $dir = new ApiDirectory();
        $dir->beginBatch();

        $this->assertNull($dir->readStaged('missing'));
    }

    public function test_stagedFileSize_returns_the_byte_count_of_a_staged_file(): void
    {
        $dir = new ApiDirectory();
        $dir->beginBatch();
        $dir->stageWrite('hello', 'abcde');

        $this->assertSame(5, $dir->stagedFileSize('hello'));
    }

    public function test_stagedFileSize_returns_null_for_a_missing_slug(): void
    {
        $dir = new ApiDirectory();
        $dir->beginBatch();

        $this->assertNull($dir->stagedFileSize('missing'));
    }

    public function test_commitBatch_makes_the_staged_content_live_and_removes_the_staging_directory(): void
    {
        $dir = new ApiDirectory();
        $dir->beginBatch();
        $dir->stageWrite('hello', '<?php new content');

        $dir->commitBatch();

        $this->assertSame('<?php new content', $dir->read('hello'));
        $this->assertDirectoryDoesNotExist($this->stagingPath());
    }

    public function test_commitBatch_preserves_a_live_file_the_batch_never_touched(): void
    {
        $dir = new ApiDirectory();
        $dir->write('keep', '<?php untouched');
        $dir->beginBatch();
        $dir->stageWrite('new-file', '<?php brand new');

        $dir->commitBatch();

        $this->assertSame('<?php untouched', $dir->read('keep'));
        $this->assertSame('<?php brand new', $dir->read('new-file'));
        // The previous set is moved aside during the swap, and does not stay on the server.
        $this->assertSame([$this->apiPath()], glob(WP_CONTENT_DIR . '/loopress/*', GLOB_ONLYDIR | GLOB_MARK));
    }

    public function test_commitBatch_removes_a_live_file_that_was_staged_for_deletion(): void
    {
        $dir = new ApiDirectory();
        $dir->write('keep', '<?php stays');
        $dir->write('old', '<?php goes');
        $dir->beginBatch();
        $dir->stageDelete('old');

        $dir->commitBatch();

        $this->assertSame('<?php stays', $dir->read('keep'));
        $this->assertNull($dir->read('old'));
    }

    public function test_commitBatch_throws_and_leaves_the_live_directory_untouched_without_a_staged_batch(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php still here');

        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('call beginBatch() first');

        try {
            $dir->commitBatch();
        } finally {
            $this->assertSame('<?php still here', $dir->read('hello'));
        }
    }

    public function test_abortBatch_discards_the_staged_batch_without_touching_the_live_directory(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php live content');
        $dir->beginBatch();
        $dir->stageWrite('hello', '<?php would-be new content');
        $dir->stageWrite('new-file', '<?php never committed');

        $dir->abortBatch();

        $this->assertDirectoryDoesNotExist($this->stagingPath());
        $this->assertSame('<?php live content', $dir->read('hello'));
        $this->assertNull($dir->read('new-file'));
    }

    public function test_abortBatch_is_a_no_op_when_nothing_is_staged(): void
    {
        $dir = new ApiDirectory();

        $dir->abortBatch();

        $this->assertDirectoryDoesNotExist($this->stagingPath());
    }

    // A failure removing the now-obsolete backup, after the swap itself already succeeded, must
    // never be reported as a commitBatch() failure (CodeRabbit finding on PR #243): the
    // deployment landed, only cleanup of the old directory didn't. Not practically reproducible
    // on a real filesystem here (root in CI/this sandbox can remove almost anything regardless
    // of permissions), hence the one place in this file that injects a Filesystem double rather
    // than exercising the real one.
    // A partial mock: the Filesystem methods it does not replace stay real, which a stub can't do.
    #[AllowMockObjectsWithoutExpectations]
    public function test_commitBatch_does_not_fail_when_only_the_post_swap_backup_cleanup_fails(): void
    {
        $filesystem = $this->getMockBuilder(Filesystem::class)->onlyMethods(['remove'])->getMock();
        $filesystem->method('remove')->willThrowException(new IOException('simulated cleanup failure'));

        $dir = new ApiDirectory($filesystem);
        $dir->write('hello', '<?php old content');
        $dir->beginBatch();
        $dir->stageWrite('hello', '<?php new content');

        $dir->commitBatch();

        $this->assertSame('<?php new content', $dir->read('hello'));
    }

    public function test_exclusively_holds_the_directory_lock_for_the_whole_work_and_releases_it(): void
    {
        $directory = new ApiDirectory();
        $lockPath  = WP_CONTENT_DIR . '/loopress/api.lock';

        $heldDuringWork = $directory->exclusively(function () use ($lockPath): bool {
            // A second handle is what a concurrent request would use: it must not get the lock.
            $other  = fopen($lockPath, 'c');
            $this->assertNotFalse($other);
            $gotIt  = flock($other, LOCK_EX | LOCK_NB);
            fclose($other);
            return !$gotIt;
        });

        $this->assertTrue($heldDuringWork);

        $thrown = null;
        try {
            $directory->exclusively(static function (): never {
                throw new FixtureException('staging failed');
            });
        } catch (\RuntimeException $e) {
            $thrown = $e;
        }
        $this->assertSame('staging failed', $thrown->getMessage(), 'the work exception must propagate');

        // Released even though the work threw.
        $after = fopen($lockPath, 'c');
        $this->assertNotFalse($after);
        $this->assertTrue(flock($after, LOCK_EX | LOCK_NB));
        fclose($after);
    }

    // ── restoreInterruptedSwap ───────────────────────────────────────────────

    // The state commitBatch() leaves when PHP dies between its two renames.
    private function interruptSwap(ApiDirectory $directory): void
    {
        $directory->write('orders', '<?php // old');
        rename(rtrim($this->apiPath(), '/'), rtrim($this->apiPath(), '/') . '.old-' . uniqid('', true));
    }

    public function test_restoreInterruptedSwap_moves_the_backup_back_when_the_live_directory_is_missing(): void
    {
        $directory = new ApiDirectory();
        $this->interruptSwap($directory);

        $restored = $directory->restoreInterruptedSwap();

        $this->assertStringStartsWith('api.old-', (string) $restored);
        $this->assertSame('<?php // old', $directory->read('orders'));
        $this->assertSame([], glob(WP_CONTENT_DIR . '/loopress/api.old-*'));
    }

    public function test_restoreInterruptedSwap_picks_the_newest_backup(): void
    {
        $directory = new ApiDirectory();
        $base      = rtrim($this->apiPath(), '/');
        mkdir($base . '.old-00000000000aa.1', 0755, true);
        file_put_contents($base . '.old-00000000000aa.1/orders.php', 'older');
        mkdir($base . '.old-00000000000bb.1', 0755, true);
        file_put_contents($base . '.old-00000000000bb.1/orders.php', 'newer');

        $this->assertSame('api.old-00000000000bb.1', $directory->restoreInterruptedSwap());
        $this->assertSame('newer', $directory->read('orders'));
    }

    public function test_restoreInterruptedSwap_leaves_an_existing_live_directory_alone(): void
    {
        $directory = new ApiDirectory();
        $this->interruptSwap($directory);
        $directory->write('orders', '<?php // new');

        $this->assertNull($directory->restoreInterruptedSwap());
        $this->assertSame('<?php // new', $directory->read('orders'));
    }

    public function test_restoreInterruptedSwap_does_nothing_without_a_backup(): void
    {
        $this->assertNull((new ApiDirectory())->restoreInterruptedSwap());
        $this->assertDirectoryDoesNotExist($this->apiPath());
    }

    public function test_restoreInterruptedSwap_waits_for_a_push_that_holds_the_lock(): void
    {
        $directory = new ApiDirectory();
        $this->interruptSwap($directory);

        // A commit between its two renames holds the lock while the live directory is missing.
        $push = fopen(WP_CONTENT_DIR . '/loopress/api.lock', 'c');
        $this->assertNotFalse($push);
        $this->assertTrue(flock($push, LOCK_EX));

        try {
            $this->assertNull($directory->restoreInterruptedSwap());
            $this->assertDirectoryDoesNotExist($this->apiPath());
        } finally {
            fclose($push);
        }
    }

    public function test_ensureExists_restores_the_backup_instead_of_creating_an_empty_directory(): void
    {
        $directory = new ApiDirectory();
        $this->interruptSwap($directory);

        $directory->ensureExists();

        $this->assertSame('<?php // old', $directory->read('orders'));
        $this->assertSame([], glob(WP_CONTENT_DIR . '/loopress/api.old-*'));
    }

    public function test_ensureExists_does_not_create_the_directory_while_another_process_holds_the_lock(): void
    {
        $directory = new ApiDirectory();
        $this->interruptSwap($directory);

        $push = fopen(WP_CONTENT_DIR . '/loopress/api.lock', 'c');
        $this->assertNotFalse($push);
        $this->assertTrue(flock($push, LOCK_EX));

        try {
            $directory->ensureExists();
            $this->assertDirectoryDoesNotExist($this->apiPath());
        } finally {
            fclose($push);
        }

        $this->assertNotNull($directory->restoreInterruptedSwap());
    }

    public function test_exclusively_restores_the_backup_before_a_writer_starts(): void
    {
        $directory = new ApiDirectory();
        $this->interruptSwap($directory);

        $directory->exclusively(static function () use ($directory): void {
            $directory->write('invoices', '<?php // new');
        });

        $this->assertSame(['invoices', 'orders'], $this->sorted($directory->listSlugs()));
        $this->assertSame([], glob(WP_CONTENT_DIR . '/loopress/api.old-*'));
    }

    // A partial mock: the Filesystem methods it does not replace stay real, which a stub can't do.
    #[AllowMockObjectsWithoutExpectations]
    public function test_exclusively_refuses_the_write_when_the_backup_cannot_be_restored(): void
    {
        $filesystem = $this->getMockBuilder(Filesystem::class)->onlyMethods(['rename'])->getMock();
        $filesystem->method('rename')->willThrowException(new IOException('simulated permission error'));
        $this->interruptSwap(new ApiDirectory());
        $directory = new ApiDirectory($filesystem);
        $backups   = glob(WP_CONTENT_DIR . '/loopress/api.old-*');
        $this->assertIsArray($backups);
        $this->assertCount(1, $backups);

        $ran    = false;
        $thrown = null;
        try {
            $directory->exclusively(static function () use (&$ran): void {
                $ran = true;
            });
        } catch (\RuntimeException $e) {
            $thrown = $e;
        }

        $this->assertFalse($ran, 'the writer must not start');
        $this->assertNotNull($thrown);
        $this->assertStringContainsString(basename($backups[0]), $thrown->getMessage());
        $this->assertSame($backups, glob(WP_CONTENT_DIR . '/loopress/api.old-*'), 'the backup stays');
        $this->assertDirectoryDoesNotExist($this->apiPath());

        // The lock is released, so the next request can still restore it.
        $this->assertNotNull((new ApiDirectory())->restoreInterruptedSwap());
    }

    public function test_ensureExists_raises_no_warning_while_another_process_holds_the_lock(): void
    {
        $directory = new ApiDirectory();
        $this->interruptSwap($directory);

        $push = fopen(WP_CONTENT_DIR . '/loopress/api.lock', 'c');
        $this->assertNotFalse($push);
        $this->assertTrue(flock($push, LOCK_EX));

        $warnings = [];
        // Catches the warning under test, restored below.
        set_error_handler(static function (int $errno, string $message) use (&$warnings): bool {
            $warnings[] = $message;
            return true;
        });
        try {
            $directory->ensureExists();
        } finally {
            restore_error_handler();
            fclose($push);
        }

        $this->assertSame([], $warnings);
        $this->assertDirectoryDoesNotExist($this->apiPath());
    }

    // A crash between the two renames leaves the files under this name only: it is what
    // restoreInterruptedSwap() looks for.
    #[AllowMockObjectsWithoutExpectations]
    public function test_commitBatch_moves_the_live_files_where_a_restore_finds_them(): void
    {
        /** @var list<string> $moves */
        $moves      = [];
        $filesystem = $this->getMockBuilder(Filesystem::class)->onlyMethods(['rename'])->getMock();
        $filesystem->method('rename')->willReturnCallback(static function (string $from, string $to) use (&$moves): void {
            $moves[] = $to;
            rename($from, $to);
        });
        $dir = new ApiDirectory($filesystem);
        $dir->write('hello', '<?php old content');
        $dir->beginBatch();

        $dir->commitBatch();

        // The last two: write() renames its temporary file too.
        $moves = array_slice($moves, -2);
        $this->assertCount(2, $moves);
        $this->assertMatchesRegularExpression('#^' . preg_quote(WP_CONTENT_DIR, '#') . '/loopress/api\.old-[0-9a-f.]+/$#', $moves[0]);
        $this->assertSame($this->apiPath(), $moves[1]);
    }

    public function test_exclusively_waits_for_the_push_that_holds_the_lock(): void
    {
        $lockPath = WP_CONTENT_DIR . '/loopress/api.lock';
        mkdir(dirname($lockPath), 0755, true);
        // Another PHP process: it says when it has the lock, and keeps it for a moment.
        $code    = '$h = fopen($argv[1], "c"); flock($h, LOCK_EX); echo "locked"; usleep(200000);';
        $process = proc_open([PHP_BINARY, '-r', $code, '--', $lockPath], [1 => ['pipe', 'w']], $pipes);
        $this->assertIsResource($process);
        $this->assertSame('locked', fread($pipes[1], 6));

        $written = (new ApiDirectory())->exclusively(static fn (): bool => file_exists($lockPath));

        proc_close($process);
        $this->assertTrue($written);
    }

    public function test_a_first_write_under_the_lock_also_blocks_the_directory_listing(): void
    {
        $directory = new ApiDirectory();

        $directory->exclusively(static fn () => $directory->write('hello', '<?php'));

        $this->assertFileExists($this->apiPath() . 'index.php');
    }

    public function test_the_lock_is_not_taken_for_granted_once_the_work_is_over(): void
    {
        $directory = new ApiDirectory();
        $directory->exclusively(static fn (): bool => true);

        $push = fopen(WP_CONTENT_DIR . '/loopress/api.lock', 'c');
        $this->assertNotFalse($push);
        $this->assertTrue(flock($push, LOCK_EX));
        try {
            $directory->ensureExists();
            $this->assertDirectoryDoesNotExist($this->apiPath());
        } finally {
            fclose($push);
        }
    }

    // A partial mock: the Filesystem methods it does not replace stay real, which a stub can't do.
    #[AllowMockObjectsWithoutExpectations]
    public function test_restoreInterruptedSwap_reports_nothing_restored_when_the_move_fails(): void
    {
        $filesystem = $this->getMockBuilder(Filesystem::class)->onlyMethods(['rename'])->getMock();
        $filesystem->method('rename')->willThrowException(new IOException('simulated permission error'));
        $this->interruptSwap(new ApiDirectory());

        $this->assertNull((new ApiDirectory($filesystem))->restoreInterruptedSwap());
    }

    // OPcache would otherwise keep serving what it knew of these paths before the crash.
    public function test_restored_files_are_read_again_by_opcache(): void
    {
        $this->interruptSwap(new ApiDirectory());
        $invalidated = [];
        OpcacheInvalidator::recordWith(static function (string $path) use (&$invalidated): void {
            $invalidated[] = $path;
        });

        try {
            (new ApiDirectory())->restoreInterruptedSwap();
        } finally {
            OpcacheInvalidator::recordWith(null);
        }

        $this->assertContains($this->apiPath() . 'orders.php', $invalidated);
    }

    public function test_listSlugs_ignores_what_is_not_a_php_file(): void
    {
        $dir = new ApiDirectory();
        $dir->write('hello', '<?php');
        file_put_contents($this->apiPath() . 'notes.txt', 'not a route');
        symlink($this->apiPath() . 'gone-target', $this->apiPath() . 'dangling.php');

        $this->assertSame(['hello'], $dir->listSlugs());
    }

    /**
     * @param string[] $values
     * @return string[]
     */
    private function sorted(array $values): array
    {
        sort($values);
        return $values;
    }
}
