<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies\Infrastructure;

use Loopress\Dependencies\Exception\ConcurrentOperationException;
use Loopress\Dependencies\Infrastructure\ComposerRunner;
use Loopress\Dependencies\Infrastructure\LoopressEnvironment;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

// Runs the real Composer application, against an empty project folder: only commands that need
// neither network nor packages.
// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class ComposerRunnerRunTest extends TestCase
{
    private string $dir;
    private LoopressEnvironment&MockObject $environment;
    private ComposerRunner $runner;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir() . '/loopress-composer-run-' . uniqid() . '/';
        mkdir($this->dir, 0777, true);
        file_put_contents($this->dir . 'composer.json', '{"name":"loopress/test","require":{}}');

        $this->environment = $this->createMock(LoopressEnvironment::class);
        $this->environment->method('getLoopressDir')->willReturn($this->dir);
        $this->runner = new ComposerRunner($this->environment);
    }

    protected function tearDown(): void
    {
        (new Filesystem())->remove($this->dir);
        parent::tearDown();
    }

    public function test_run_executes_the_composer_command_in_the_loopress_folder_and_returns_its_output(): void
    {
        $this->environment->expects($this->once())->method('ensureInitialized');

        $result = $this->runner->run(['validate'], ['--no-check-publish' => true, '--no-check-lock' => true]);

        $this->assertSame(0, $result['exit_code']);
        $this->assertStringContainsString('is valid', (string) $result['output']);
    }

    public function test_a_failing_command_reports_its_exit_code(): void
    {
        file_put_contents($this->dir . 'composer.json', '{not json');

        $result = $this->runner->run(['validate']);

        $this->assertNotSame(0, $result['exit_code']);
    }

    public function test_the_process_environment_is_restored_and_the_lock_released_afterwards(): void
    {
        $original = getenv('COMPOSER_HOME');
        putenv('COMPOSER_HOME=/before/composer');
        $home = getenv('HOME');

        $this->runner->run(['validate'], ['--no-check-publish' => true]);

        $this->assertSame('/before/composer', getenv('COMPOSER_HOME'));
        $this->assertSame($home, getenv('HOME'));
        putenv($original === false ? 'COMPOSER_HOME' : "COMPOSER_HOME={$original}");

        // A second operation can take the lock again.
        $this->assertSame(0, $this->runner->run(['validate'], ['--no-check-publish' => true])['exit_code']);
    }

    public function test_composer_home_and_cache_live_under_the_loopress_folder_never_in_the_shared_tmp(): void
    {
        $cacheDirBefore = getenv('COMPOSER_CACHE_DIR');

        // `config --list --global` prints the resolved home and cache-dir.
        $result = $this->runner->run(['config'], ['--list' => true, '--global' => true]);
        $this->assertSame(0, $result['exit_code'], $result['output']);

        $base = rtrim($this->dir, '/') . '/.composer/';
        $this->assertStringContainsString('[home] ' . $base, $result['output']);
        $this->assertStringContainsString('[cache-dir] ' . $base . 'cache', $result['output']);
        $this->assertStringNotContainsString(sys_get_temp_dir() . '/.composer', $result['output']);

        $this->assertFileExists($this->dir . '.composer/index.php');
        $this->assertFileExists($this->dir . '.composer/.htaccess');
        $this->assertSame($cacheDirBefore, getenv('COMPOSER_CACHE_DIR'));
    }

    public function test_a_second_operation_while_one_runs_is_refused(): void
    {
        $held = fopen($this->dir . '.loopress.lock', 'c');
        $this->assertNotFalse($held);
        flock($held, LOCK_EX);

        try {
            $this->runner->run(['validate']);
            $this->fail('Expected ConcurrentOperationException');
        } catch (ConcurrentOperationException $e) {
            $this->assertStringContainsString('Another Composer operation', $e->getMessage());
        } finally {
            fclose($held);
        }
    }

    // wp-admin asks for `audit` and `outdated` at once: refused, the security advisories of the
    // site's packages are not shown.
    public function test_a_read_waits_for_the_operation_that_runs(): void
    {
        [$holder, $pipes] = $this->holdLock('');

        $result = $this->runner->run(['outdated'], ['--direct' => true, '--format' => 'json']);

        $this->assertSame(0, $result['exit_code'], $result['output']);
        fclose($pipes[1]);
        proc_close($holder);
    }

    // The Dependencies tab runs both reads when it opens: a package removed meanwhile was refused.
    public function test_a_change_waits_for_a_read_that_runs(): void
    {
        [$holder, $pipes] = $this->holdLock('read');

        $result = $this->runner->run(['validate']);

        $this->assertStringContainsString('composer.json', $result['output']);
        fclose($pipes[1]);
        proc_close($holder);
    }

    public function test_a_change_does_not_wait_for_another_change_after_a_read(): void
    {
        $this->runner->run(['outdated'], ['--direct' => true, '--format' => 'json']);
        [$holder, $pipes] = $this->holdLock('edit');

        try {
            $this->runner->run(['validate']);
            $this->fail('Expected ConcurrentOperationException');
        } catch (ConcurrentOperationException $e) {
            $this->assertStringContainsString('Another Composer operation', $e->getMessage());
        } finally {
            fclose($pipes[1]);
            proc_close($holder);
        }
    }

    // The next holder has the lock and has not written what it is yet: the change before it must not
    // be read as still running.
    public function test_a_change_that_ran_does_not_leave_its_mark_behind(): void
    {
        $this->runner->run(['validate']);
        [$holder, $pipes] = $this->holdLock('');

        $result = $this->runner->run(['validate']);

        $this->assertStringContainsString('composer.json', $result['output']);
        fclose($pipes[1]);
        proc_close($holder);
    }

    public function test_exclusively_keeps_the_lock_between_its_runs(): void
    {
        $this->runner->exclusively(function (): void {
            $this->assertSame(0, $this->runner->run(['validate'], ['--no-check-publish' => true])['exit_code']);

            $other = fopen($this->dir . '.loopress.lock', 'r');
            $this->assertNotFalse($other);
            $this->assertFalse(flock($other, LOCK_EX | LOCK_NB));
            fclose($other);
        });

        $other = fopen($this->dir . '.loopress.lock', 'r');
        $this->assertNotFalse($other);
        $this->assertTrue(flock($other, LOCK_EX | LOCK_NB));
        fclose($other);
    }

    /** @return array{resource, array<int, resource>} another process holding the lock for 0.7 s */
    private function holdLock(string $mark): array
    {
        $script = '$lock = fopen($argv[1], "c"); flock($lock, LOCK_EX); fwrite($lock, $argv[2]); echo "held"; usleep(700000);';
        $holder = proc_open([PHP_BINARY, '-r', $script, $this->dir . '.loopress.lock', $mark], [1 => ['pipe', 'w']], $pipes);
        $this->assertNotFalse($holder);
        $this->assertSame('held', fread($pipes[1], 4));

        return [$holder, $pipes];
    }
}
