<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Hooks\RestApi;

use Brain\Monkey;
use Brain\Monkey\Functions;
use Loopress\Dependencies\Infrastructure\LoopressEnvironment;
use Loopress\Hooks\Attribute\Filter;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Hooks\RestApi\HookLoader;
use Loopress\Tests\Stubs\FixtureException;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Filesystem\Filesystem;

// A global-namespace class (see TestHookLoaderCollisionFixtureClass.php), can't be PSR-4
// autoloaded: required explicitly so it already exists by the time
// test_loadAndRegister_skips_a_class_name_collision_without_registering_anything runs.
require_once __DIR__ . '/TestHookLoaderCollisionFixtureClass.php';

class HookLoaderTest extends TestCase
{
    use DigsIntoArrays;

    private string $tmpDir;
    private HooksDirectory $directory;
    private LoopressEnvironment&MockObject $environment;

    /** @var array<string, mixed> */
    private array $updatedOptions = [];

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();

        $this->tmpDir = sys_get_temp_dir() . '/loopress-hook-loader-test-' . uniqid();
        mkdir($this->tmpDir, 0755, true);
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }

        $this->directory = new HooksDirectory();
        $this->environment = $this->createMock(LoopressEnvironment::class);
        $this->environment->method('getAutoloadPath')->willReturn(null);
        Functions\when('get_option')->justReturn([]);
    }

    protected function tearDown(): void
    {
        $this->rrmdir(WP_CONTENT_DIR . '/loopress');
        $this->rrmdir($this->tmpDir);
        Monkey\tearDown();
        parent::tearDown();
    }

    private function rrmdir(string $dir): void
    {
        (new Filesystem())->remove($dir);
    }

    // ── bindingsFor: actions ─────────────────────────────────────────────────

    public function test_bindingsFor_returns_one_action_binding_with_hook_priority_and_accepted_args(): void
    {
        $loader   = new HookLoader($this->directory, $this->environment);
        $bindings = $loader->bindingsFor(new HookLoaderTestFixtureAction(), 'slug');

        $this->assertCount(1, $bindings['actions']);
        $this->assertSame('init', $bindings['actions'][0]['hook']);
        $this->assertSame(20, $bindings['actions'][0]['priority']);
        $this->assertSame(2, $bindings['actions'][0]['acceptedArgs']);
        $this->assertSame([], $bindings['filters']);
        $this->assertSame([], $bindings['crons']);
    }

    public function test_bindingsFor_action_callback_forwards_all_received_args(): void
    {
        $instance = new HookLoaderTestFixtureAction();
        $loader   = new HookLoader($this->directory, $this->environment);
        $binding  = $loader->bindingsFor($instance, 'slug')['actions'][0];

        ($binding['callback'])('a-value', 'b-value');

        $this->assertSame(['a-value', 'b-value'], $instance->calledWith);
    }

    public function test_bindingsFor_action_callback_catches_a_throw_and_does_not_propagate(): void
    {
        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingAction(), 'slug')['actions'][0];

        ($binding['callback'])();

        $this->addToAssertionCount(1); // reaching this line means the throw was caught, not fatal
    }

    // ── bindingsFor: filters ─────────────────────────────────────────────────

    public function test_bindingsFor_returns_one_filter_binding_with_hook_and_priority(): void
    {
        $loader   = new HookLoader($this->directory, $this->environment);
        $bindings = $loader->bindingsFor(new HookLoaderTestFixtureFilter(), 'slug');

        $this->assertCount(1, $bindings['filters']);
        $this->assertSame('the_content', $bindings['filters'][0]['hook']);
        $this->assertSame(20, $bindings['filters'][0]['priority']);
    }

    public function test_bindingsFor_filter_callback_returns_the_methods_return_value(): void
    {
        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureFilter(), 'slug')['filters'][0];

        $this->assertSame('hello-tweaked', ($binding['callback'])('hello'));
    }

    public function test_bindingsFor_filter_callback_returns_the_original_value_unchanged_on_a_throw(): void
    {
        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingFilter(), 'slug')['filters'][0];

        $this->assertSame('original', ($binding['callback'])('original'));
    }

    public function test_a_filter_with_onError_throw_records_the_error_then_rethrows(): void
    {
        $this->directory->write('throwing', "<?php\ndeclare(strict_types=1);\nfinal class Throwing {}\n");
        Functions\expect('update_option')->once()->andReturn(true);

        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingFilterStrict(), 'throwing')['filters'][0];

        $this->expectException(FixtureException::class);
        $this->expectExceptionMessage('boom on: original');
        ($binding['callback'])('original');
    }

    public function test_an_action_with_onError_throw_records_the_error_then_rethrows(): void
    {
        $this->directory->write('throwing', "<?php\ndeclare(strict_types=1);\nfinal class Throwing {}\n");
        Functions\expect('update_option')->once()->andReturn(true);

        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingActionStrict(), 'throwing')['actions'][0];

        $this->expectException(FixtureException::class);
        ($binding['callback'])();
    }

    public function test_an_unknown_onError_value_is_refused(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        $filter = new Filter('the_content', onError: 'ignore');
        unset($filter);
    }

    public function test_a_throwing_callback_records_its_error_for_the_file_version_that_threw_it(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Throwing {}\n";
        $this->directory->write('throwing', $content);
        Functions\when('get_option')->justReturn([]);
        Functions\expect('update_option')
            ->once()
            ->with(HooksDirectory::RUNTIME_ERRORS_OPTION, \Mockery::on(static function (array $errors) use ($content): bool {
                $entry = self::arrayAt($errors, 'throwing');
                return $entry['type'] === 'filter'
                    && $entry['method'] === 'tweak'
                    && $entry['message'] === 'boom on: original'
                    && $entry['revision'] === hash('sha256', $content);
            }), false)
            ->andReturn(true);

        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingFilter(), 'throwing')['filters'][0];

        $this->assertSame('original', ($binding['callback'])('original'));
    }

    public function test_the_same_runtime_error_is_written_at_most_once_a_minute(): void
    {
        $this->directory->write('throwing', "<?php\ndeclare(strict_types=1);\nfinal class Throwing {}\n");
        Functions\when('get_option')->justReturn([]);
        Functions\expect('update_option')->once()->andReturn(true);

        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingFilter(), 'throwing')['filters'][0];

        ($binding['callback'])('original');
        ($binding['callback'])('original');
        ($binding['callback'])('original');

        $this->addToAssertionCount(1); // Mockery verifies the single write above in tearDown
    }

    public function test_a_malformed_stored_entry_counts_as_no_previous_record(): void
    {
        $this->directory->write('throwing', "<?php\ndeclare(strict_types=1);\nfinal class Throwing {}\n");
        Functions\when('get_option')->justReturn(['throwing' => 'not an entry']);
        Functions\expect('update_option')->once()->andReturn(true);

        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingFilter(), 'throwing')['filters'][0];

        $this->assertSame('original', ($binding['callback'])('original'));
    }

    public function test_a_failure_to_record_a_runtime_error_never_breaks_the_request(): void
    {
        $this->directory->write('throwing', "<?php\ndeclare(strict_types=1);\nfinal class Throwing {}\n");
        Functions\when('get_option')->justReturn([]);
        Functions\when('update_option')->alias(static function (): never {
            throw new FixtureException('database gone');
        });

        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureThrowingFilter(), 'throwing')['filters'][0];

        $this->assertSame('original', ($binding['callback'])('original'));
    }

    public function test_bindingsFor_filter_binding_requests_at_least_one_accepted_arg_from_wp_even_when_declared_as_zero(): void
    {
        // add_filter()'s own $accepted_args controls how many args *our wrapper* receives from
        // WP, not how many the developer's method receives: it must stay at least 1 so the
        // wrapper always has the original value on hand for its fail-open path below, even for
        // a method that itself declares acceptedArgs: 0.
        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureFilterZeroAcceptedArgs(), 'slug')['filters'][0];

        $this->assertSame(1, $binding['acceptedArgs']);
    }

    public function test_bindingsFor_filter_callback_falls_back_to_the_original_value_on_a_throw_even_with_zero_accepted_args(): void
    {
        $loader  = new HookLoader($this->directory, $this->environment);
        $binding = $loader->bindingsFor(new HookLoaderTestFixtureFilterZeroAcceptedArgs(), 'slug')['filters'][0];

        // The wrapper still receives 'original' as its own first argument (acceptedArgs was
        // bumped to 1 above), even though the user's zero-arg method never sees it.
        $this->assertSame('original', ($binding['callback'])('original'));
    }

    // ── bindingsFor: cron ────────────────────────────────────────────────────

    public function test_bindingsFor_returns_one_cron_binding_defaulting_the_hook_name(): void
    {
        $loader   = new HookLoader($this->directory, $this->environment);
        $bindings = $loader->bindingsFor(new HookLoaderTestFixtureCron(), 'cleanup-job');

        $this->assertCount(1, $bindings['crons']);
        $this->assertSame('loopress_hooks_cron_cleanup-job_cleanup', $bindings['crons'][0]['hook']);
        $this->assertSame('daily', $bindings['crons'][0]['recurrence']);
    }

    // ── bindingsFor: mixed ───────────────────────────────────────────────────

    public function test_bindingsFor_returns_all_three_kinds_for_a_mixed_class(): void
    {
        $loader   = new HookLoader($this->directory, $this->environment);
        $bindings = $loader->bindingsFor(new HookLoaderTestFixtureMixed(), 'slug');

        $this->assertCount(1, $bindings['actions']);
        $this->assertCount(1, $bindings['filters']);
        $this->assertCount(1, $bindings['crons']);
    }

    // ── loadAndRegister ──────────────────────────────────────────────────────

    public function test_loadAndRegister_binds_an_action(): void
    {
        $this->directory->write(
            'on-init',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Action;\nfinal class TestLoaderOnInit\n{\n    #[Action('init', priority: 5)]\n    public function run(): void {}\n}\n",
        );

        Functions\expect('add_action')->once()->with('init', \Mockery::type(\Closure::class), 5, 1);
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectation above in tearDown
    }

    public function test_loadAndRegister_restores_the_hooks_left_in_a_backup_by_an_interrupted_push(): void
    {
        $this->directory->write(
            'on-init-restored',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Action;\nfinal class TestLoaderOnInitRestored\n{\n    #[Action('init')]\n    public function run(): void {}\n}\n",
        );
        $live = WP_CONTENT_DIR . '/loopress/hooks';
        rename($live, $live . '.old-' . uniqid('', true));

        Functions\expect('add_action')->once()->with('init', \Mockery::type(\Closure::class), 10, 1);
        $errors = null;
        Functions\when('update_option')->alias(static function (string $option, mixed $value) use (&$errors): bool {
            $errors = $value;
            return true;
        });

        (new HookLoader($this->directory, $this->environment))->loadAndRegister();

        $this->assertDirectoryExists($live);
        $this->assertIsArray($errors);
        $this->assertArrayHasKey(HookLoader::RESTORED_KEY, $errors);
        $reason = $errors[HookLoader::RESTORED_KEY];
        $this->assertIsString($reason);
        $this->assertStringContainsString('interrupted push', $reason);
    }

    public function test_loadAndRegister_binds_a_filter(): void
    {
        $this->directory->write(
            'tweak-content',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Filter;\nfinal class TestLoaderTweakContent\n{\n    #[Filter('the_content')]\n    public function tweak(string \$c): string { return \$c; }\n}\n",
        );

        Functions\expect('add_filter')->once()->with('the_content', \Mockery::type(\Closure::class), 10, 1);
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectation above in tearDown
    }

    public function test_loadAndRegister_schedules_a_cron_job(): void
    {
        $this->directory->write(
            'cleanup',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class TestLoaderCleanup\n{\n    #[Cron('hourly')]\n    public function run(): void {}\n}\n",
        );

        Functions\expect('add_action')->once()->with('loopress_hooks_cron_cleanup_run', \Mockery::type(\Closure::class));
        Functions\expect('wp_next_scheduled')->once()->with('loopress_hooks_cron_cleanup_run')->andReturn(false);
        Functions\expect('wp_schedule_event')->once()->with(\Mockery::type('int'), 'hourly', 'loopress_hooks_cron_cleanup_run')->andReturn(true);
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectations above in tearDown
    }

    public function test_loadAndRegister_does_not_reschedule_an_already_scheduled_cron_job(): void
    {
        // Distinct slug (and class) from test_loadAndRegister_schedules_a_cron_job: both write
        // one file per process at a path that stays fixed (WP_CONTENT_DIR is define()d once),
        // and HookLoader require_once's it. Reusing the slug means whichever test runs second
        // gets a no-op require_once, its class never loads, and it fails order-dependently.
        $this->directory->write(
            'cleanup-scheduled',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class TestLoaderCleanupScheduled\n{\n    #[Cron('daily')]\n    public function run(): void {}\n}\n",
        );

        Functions\when('add_action')->justReturn(true);
        Functions\when('wp_next_scheduled')->justReturn(12345);
        Functions\expect('wp_schedule_event')->never();
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies wp_schedule_event was never called in tearDown
    }

    public function test_loadAndRegister_records_the_cron_jobs_it_scheduled(): void
    {
        $this->directory->write(
            'cleanup-recorded',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class TestLoaderCleanupRecorded\n{\n    #[Cron('daily')]\n    public function run(): void {}\n}\n",
        );

        Functions\when('add_action')->justReturn(true);
        Functions\when('wp_next_scheduled')->justReturn(false);
        Functions\when('wp_schedule_event')->justReturn(true);
        $this->captureUpdatedOptions();

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->assertSame(['cleanup-recorded' => ['loopress_hooks_cron_cleanup-recorded_run']], $this->updatedOptions[HooksDirectory::SCHEDULED_CRONS_OPTION] ?? null);
    }

    public function test_loadAndRegister_never_records_nor_clears_an_event_it_did_not_schedule(): void
    {
        $this->directory->write(
            'cleanup-foreign',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class TestLoaderCleanupForeign\n{\n    #[Cron('daily', hook: 'other_plugin_job')]\n    public function run(): void {}\n}\n",
        );

        Functions\when('add_action')->justReturn(true);
        Functions\when('wp_next_scheduled')->justReturn(12345);
        Functions\expect('wp_clear_scheduled_hook')->never();
        $this->captureUpdatedOptions();

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->assertArrayNotHasKey(HooksDirectory::SCHEDULED_CRONS_OPTION, $this->updatedOptions);
    }

    public function test_loadAndRegister_keeps_a_recorded_hook_that_is_still_declared(): void
    {
        $this->directory->write(
            'cleanup-kept',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class TestLoaderCleanupKept\n{\n    #[Cron('daily')]\n    public function run(): void {}\n}\n",
        );
        $this->scheduledCronsOptionReturns(['cleanup-kept' => ['loopress_hooks_cron_cleanup-kept_run']]);

        Functions\when('add_action')->justReturn(true);
        Functions\when('wp_next_scheduled')->justReturn(12345);
        Functions\expect('wp_clear_scheduled_hook')->never();
        $this->captureUpdatedOptions();

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->assertArrayNotHasKey(HooksDirectory::SCHEDULED_CRONS_OPTION, $this->updatedOptions);
    }

    public function test_loadAndRegister_unschedules_the_cron_jobs_of_a_removed_file(): void
    {
        $this->scheduledCronsOptionReturns(['removed' => ['loopress_hooks_cron_removed_run']]);

        Functions\expect('wp_clear_scheduled_hook')->once()->with('loopress_hooks_cron_removed_run');
        $this->captureUpdatedOptions();

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->assertSame([], $this->updatedOptions[HooksDirectory::SCHEDULED_CRONS_OPTION] ?? null);
    }

    public function test_loadAndRegister_unschedules_the_cron_jobs_of_a_removed_file_with_a_numeric_slug(): void
    {
        $this->scheduledCronsOptionReturns(['2024' => ['loopress_hooks_cron_2024_run']]);

        Functions\expect('wp_clear_scheduled_hook')->once()->with('loopress_hooks_cron_2024_run');
        $this->captureUpdatedOptions();

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->assertSame([], $this->updatedOptions[HooksDirectory::SCHEDULED_CRONS_OPTION] ?? null);
    }

    public function test_loadAndRegister_unschedules_a_cron_method_removed_from_a_file_it_keeps(): void
    {
        $this->directory->write(
            'cleanup-trimmed',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class TestLoaderCleanupTrimmed\n{\n    #[Cron('daily')]\n    public function run(): void {}\n}\n",
        );
        $this->scheduledCronsOptionReturns([
            'cleanup-trimmed' => ['loopress_hooks_cron_cleanup-trimmed_run', 'loopress_hooks_cron_cleanup-trimmed_purge'],
        ]);

        Functions\when('add_action')->justReturn(true);
        Functions\when('wp_next_scheduled')->justReturn(12345);
        Functions\expect('wp_clear_scheduled_hook')->once()->with('loopress_hooks_cron_cleanup-trimmed_purge');
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectation above in tearDown
    }

    public function test_loadAndRegister_keeps_the_cron_jobs_of_a_file_that_failed_to_load(): void
    {
        $this->directory->write(
            'cleanup-broken',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nfinal class TestLoaderCleanupBrokenA {}\nfinal class TestLoaderCleanupBrokenB {}\n",
        );
        $this->scheduledCronsOptionReturns(['cleanup-broken' => ['loopress_hooks_cron_cleanup-broken_run']]);

        Functions\expect('wp_clear_scheduled_hook')->never();
        $this->captureUpdatedOptions();

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->assertArrayNotHasKey(HooksDirectory::SCHEDULED_CRONS_OPTION, $this->updatedOptions);
    }

    public function test_loadAndRegister_keeps_a_cron_hook_another_file_still_declares(): void
    {
        $this->directory->write(
            'cleanup-shared',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class TestLoaderCleanupShared\n{\n    #[Cron('daily', hook: 'acme_cleanup')]\n    public function run(): void {}\n}\n",
        );
        $this->scheduledCronsOptionReturns(['removed-twin' => ['acme_cleanup']]);

        Functions\when('add_action')->justReturn(true);
        Functions\when('wp_next_scheduled')->justReturn(12345);
        Functions\expect('wp_clear_scheduled_hook')->never();
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectation above in tearDown
    }

    public function test_loadAndRegister_ignores_a_malformed_scheduled_crons_option(): void
    {
        $this->scheduledCronsOptionReturns(['removed' => 'not-a-list', 'other' => [42, 'loopress_hooks_cron_other_run']]);

        Functions\expect('wp_clear_scheduled_hook')->once()->with('loopress_hooks_cron_other_run');
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectation above in tearDown
    }

    private function captureUpdatedOptions(): void
    {
        Functions\when('update_option')->alias(function (string $name, mixed $value): bool {
            $this->updatedOptions[$name] = $value;
            return true;
        });
    }

    /** @param array<mixed> $stored */
    private function scheduledCronsOptionReturns(array $stored): void
    {
        Functions\when('get_option')->alias(
            static fn (string $name, mixed $fallback = false): mixed => $name === HooksDirectory::SCHEDULED_CRONS_OPTION ? $stored : $fallback,
        );
    }

    public function test_loadAndRegister_fails_a_file_with_no_hook_methods(): void
    {
        $this->directory->write(
            'plain',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nfinal class TestLoaderPlain\n{\n    public function notAHook(): void {}\n}\n",
        );

        Functions\expect('update_option')
            ->once()
            ->with(HooksDirectory::LOAD_ERRORS_OPTION, ['plain' => 'no public #[Action], #[Filter], or #[Cron] method found, nothing registered'], true)
            ->andReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectation above in tearDown
    }

    public function test_loadAndRegister_skips_a_file_with_more_than_one_class(): void
    {
        $this->directory->write(
            'two-classes',
            "<?php\nnamespace Loopress\\Tests\\Unit\\Hooks\\RestApi;\nuse Loopress\\Hooks\\Attribute\\Action;\nfinal class TestLoaderTwoA { #[Action('init')] public function run(): void {} }\nfinal class TestLoaderTwoB {}\n",
        );

        Functions\expect('add_action')->never();
        Functions\expect('update_option')
            ->once()
            ->with(HooksDirectory::LOAD_ERRORS_OPTION, $this->arrayHasKey('two-classes'), true)
            ->andReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies the expectations above in tearDown
    }

    public function test_loadAndRegister_skips_a_class_name_collision_without_registering_anything(): void
    {
        // TestHookLoaderCollisionFixture (global namespace) is already declared by the
        // require_once at the top of this file, standing in for "already loaded by WP core,
        // another plugin, or another hooks/ file this same request".
        $this->directory->write(
            'colliding',
            "<?php\nuse Loopress\\Hooks\\Attribute\\Action;\nfinal class TestHookLoaderCollisionFixture { #[Action('init')] public function run(): void {} }\n",
        );

        Functions\expect('add_action')->never();
        Functions\when('update_option')->justReturn(true);

        $loader = new HookLoader($this->directory, $this->environment);
        $loader->loadAndRegister();

        $this->addToAssertionCount(1); // Mockery verifies add_action was never called in tearDown
    }
}
