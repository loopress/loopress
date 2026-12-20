<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Hooks\RestApi;

use Loopress\Tests\Stubs\RestRequest;
use Brain\Monkey\Functions;
use Loopress\Hooks\Infrastructure\HooksDirectory;
use Loopress\Hooks\RestApi\HookFilesController;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class HookFilesControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private HooksDirectory&MockObject $directory;
    private HookFilesController $controller;

    protected function setUp(): void
    {
        parent::setUp();

        $this->directory = $this->createMock(HooksDirectory::class);
        // The lock itself is AbstractFilesDirectory's concern (see ApiDirectoryTest); here it just runs the work.
        $this->directory->method('exclusively')->willReturnCallback(static fn (callable $work): mixed => $work());
        // Real default cap: an unstubbed mock int-return would be 0 and reject every push.
        $this->directory->method('maxFileBytes')->willReturn(512 * 1024);
        $this->controller = new HookFilesController($this->directory);
        // list_files() reads HookLoader's boot-time load-error option; no errors by default,
        // overridden per-test below where the error-badge behavior is under test.
        Functions\when('get_option')->justReturn([]);
    }

    // ── isValidFilename ──────────────────────────────────────────────────────

    public function test_isValidFilename_accepts_a_plain_kebab_case_name(): void
    {
        $this->assertTrue(HookFilesController::isValidFilename('hello'));
        $this->assertTrue(HookFilesController::isValidFilename('content-filters'));
    }

    public function test_isValidFilename_accepts_a_nested_path(): void
    {
        $this->assertTrue(HookFilesController::isValidFilename('content/filters'));
    }

    public function test_isValidFilename_rejects_path_traversal(): void
    {
        $this->assertFalse(HookFilesController::isValidFilename('../../../wp-config'));
        $this->assertFalse(HookFilesController::isValidFilename('content/..'));
    }

    public function test_isValidFilename_rejects_malformed_input(): void
    {
        $this->assertFalse(HookFilesController::isValidFilename(''));
        $this->assertFalse(HookFilesController::isValidFilename('/leading-slash'));
        $this->assertFalse(HookFilesController::isValidFilename('trailing-slash/'));
        $this->assertFalse(HookFilesController::isValidFilename('double//slash'));
        $this->assertFalse(HookFilesController::isValidFilename('WITH_MAJ_HOOK'));
        $this->assertFalse(HookFilesController::isValidFilename('[bracket]'));
        $this->assertFalse(HookFilesController::isValidFilename(123));
    }

    // Regression: 'index' alone matches FILENAME_PATTERN like any other kebab-case segment,
    // but HooksDirectory::listSlugs() silently excludes any file named index.php (its own
    // anti-listing guard), at any depth. Without this, push_file() would 200 a hook that then
    // never appears in list_files()/listSlugs() and never loads.
    public function test_isValidFilename_rejects_a_filename_whose_last_segment_is_index(): void
    {
        $this->assertFalse(HookFilesController::isValidFilename('index'));
        $this->assertFalse(HookFilesController::isValidFilename('content/index'));
    }

    public function test_isValidFilename_accepts_a_filename_that_merely_contains_index(): void
    {
        $this->assertTrue(HookFilesController::isValidFilename('index-page-hooks'));
        $this->assertTrue(HookFilesController::isValidFilename('index/content-filters'));
    }

    // ── list_files ───────────────────────────────────────────────────────────

    public function test_list_files_returns_content_with_the_guard_stripped(): void
    {
        $guarded = "<?php\ndeclare(strict_types=1);\nif (!defined('ABSPATH')) {\n    exit;\n}\nfinal class Hello {}\n";
        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn($guarded);

        $response = $this->controller->list_files();

        $this->assertSame(200, $response->status);
        $this->assertSame('hello', self::at($response->data, 0, 'filename'));
        $this->assertStringNotContainsString('ABSPATH', self::stringAt($response->data, 0, 'content'));
        // Hooks have no permission concept: the public flag is API-only, never added here.
        $this->assertArrayNotHasKey('public', self::arrayAt($response->data, 0));
    }

    public function test_list_files_skips_a_slug_whose_file_disappeared(): void
    {
        $this->directory->method('listSlugs')->willReturn(['gone']);
        $this->directory->method('read')->with('gone')->willReturn(null);

        $response = $this->controller->list_files();

        $this->assertSame([], $response->data);
    }

    public function test_list_files_adds_an_error_field_for_a_file_that_failed_to_load_at_boot(): void
    {
        Functions\when('get_option')->justReturn(['broken' => 'expected exactly one class declaration, found none']);
        $this->directory->method('listSlugs')->willReturn(['broken']);
        $this->directory->method('read')->with('broken')->willReturn("<?php\nfunction not_a_class(): void {}\n");

        $response = $this->controller->list_files();

        $this->assertSame('expected exactly one class declaration, found none', self::at($response->data, 0, 'error'));
    }

    public function test_list_files_reports_the_last_runtime_error_of_the_file_version_that_threw_it(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $this->stubRuntimeErrors(['hello' => ['type' => 'filter', 'method' => 'tweak', 'message' => 'boom', 'at' => 0, 'revision' => hash('sha256', $content)]]);
        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn($content);

        $response = $this->controller->list_files();

        $this->assertSame(
            ['type' => 'filter', 'method' => 'tweak', 'message' => 'boom', 'at' => '1970-01-01T00:00:00+00:00'],
            self::at($response->data, 0, 'runtimeError'),
        );
    }

    public function test_list_files_drops_a_runtime_error_once_the_file_was_pushed_again(): void
    {
        $this->stubRuntimeErrors(['hello' => ['type' => 'filter', 'method' => 'tweak', 'message' => 'boom', 'at' => 0, 'revision' => 'older-version']]);
        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn("<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n");

        $response = $this->controller->list_files();

        $this->assertArrayNotHasKey('runtimeError', self::arrayAt($response->data, 0));
    }

    /** @param array<string, mixed> $errors */
    private function stubRuntimeErrors(array $errors): void
    {
        Functions\when('get_option')->alias(
            static fn (string $name, mixed $fallback = false): mixed => $name === HooksDirectory::RUNTIME_ERRORS_OPTION ? $errors : $fallback,
        );
    }

    public function test_list_files_omits_the_error_field_for_a_file_absent_from_the_load_errors_option(): void
    {
        Functions\when('get_option')->justReturn(['some-other-file' => 'boom']);
        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn("<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n");

        $response = $this->controller->list_files();

        $this->assertArrayNotHasKey('error', self::arrayAt($response->data, 0));
    }

    public function test_list_files_annotates_each_entry_with_its_hook_bindings(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nuse Loopress\\Hooks\\Attribute\\Action;\nfinal class Hello {\n    #[Action('init')]\n    public function run(): void {}\n}\n";
        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn($content);

        $response = $this->controller->list_files();

        $this->assertSame([['type' => 'action', 'hook' => 'init', 'recurrence' => null]], self::at($response->data, 0, 'hooks'));
    }

    public function test_push_file_warns_about_a_security_hook_without_onError_throw(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nuse Loopress\\Hooks\\Attribute\\Filter;\nfinal class Caps {\n    #[Filter('user_has_cap')]\n    public function caps(array \$c): array { return \$c; }\n}\n";

        $response = $this->controller->push_file(RestRequest::with(['filename' => 'caps', 'content' => $content]));

        $this->assertCount(1, self::arrayAt($response->data, 'warnings'));
        $this->assertStringContainsString("hooks/caps.php: caps() is on the security hook 'user_has_cap'", self::stringAt($response->data, 'warnings', 0));
    }

    public function test_push_file_does_not_warn_with_onError_throw(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nuse Loopress\\Hooks\\Attribute\\Filter;\nfinal class Caps {\n    #[Filter('user_has_cap', onError: 'throw')]\n    public function caps(array \$c): array { return \$c; }\n}\n";

        $response = $this->controller->push_file(RestRequest::with(['filename' => 'caps', 'content' => $content]));

        $this->assertArrayNotHasKey('warnings', (array) $response->data);
    }

    public function test_list_files_reports_when_a_named_cron_runs_next(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nuse Loopress\\Hooks\\Attribute\\Cron;\nfinal class Nightly {\n    #[Cron('daily', 'nightly_job')]\n    public function run(): void {}\n    #[Cron('hourly')]\n    public function other(): void {}\n}\n";
        $this->directory->method('listSlugs')->willReturn(['nightly']);
        $this->directory->method('read')->with('nightly')->willReturn($content);
        Functions\when('wp_next_scheduled')->alias(static fn (string $hook): int|false => $hook === 'nightly_job' ? 1767225600 : false);

        $hooks = self::at($this->controller->list_files()->data, 0, 'hooks');

        $this->assertSame('2026-01-01T00:00:00+00:00', self::at($hooks, 0, 'nextRun'));
        $this->assertNull(self::at($hooks, 1, 'nextRun'));
    }

    // ── push_file ────────────────────────────────────────────────────────────

    public function test_push_file_returns_400_for_a_filename_the_register_routes_validate_callback_would_reject(): void
    {
        $request = RestRequest::with(['filename' => '../../../wp-config', 'content' => '<?php']);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
    }

    public function test_push_file_writes_the_guarded_content(): void
    {
        $request = RestRequest::with([
            'filename' => 'hello',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n",
        ]);

        $this->directory->expects($this->once())
            ->method('write')
            ->with('hello', $this->stringContains("if (!defined('ABSPATH'))"));

        $response = $this->controller->push_file($request);

        $this->assertSame(200, $response->status);
    }

    // ── expectedRevision (#234) ─────────────────────────────────────────────
    //
    // The full matrix (revision present/stable, match/stale/missing-file/non-string
    // expectedRevision) lives once in ApiFilesControllerTest: this behavior is inherited
    // unchanged from AbstractFilesController, not reimplemented per controller. This single
    // smoke test just confirms HookFilesController is wired to it the same way.

    public function test_push_file_enforces_the_expectedRevision_precondition(): void
    {
        $current = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $this->directory->method('read')->with('hello')->willReturn($current);
        $this->directory->expects($this->never())->method('write');

        $request = RestRequest::with([
            'filename'         => 'hello',
            'content'          => "<?php\ndeclare(strict_types=1);\nuse Loopress\\Hooks\\Attribute\\Action;\nfinal class Hello {\n    #[Action('init')]\n    public function run(): void {}\n}\n",
            'expectedRevision' => 'not-the-current-revision',
        ]);

        $response = $this->controller->push_file($request);

        $this->assertSame(412, $response->status);
        $this->assertStringContainsString('changed on WordPress since it was last read', self::stringAt($response->data, 'error'));
    }

    public function test_push_file_returns_400_when_content_has_no_declare_strict_types(): void
    {
        $request = RestRequest::with(['filename' => 'hello', 'content' => "<?php\nfinal class Hello {}\n"]);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
    }

    public function test_push_file_returns_400_when_content_has_invalid_php_syntax(): void
    {
        $request = RestRequest::with([
            'filename' => 'broken',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Broken {\n    public function onInit() {\n        return 1\n    }\n}\n",
        ]);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('syntax', strtolower(self::stringAt($response->data, 'error')));
    }

    public function test_push_file_returns_400_when_content_declares_no_class(): void
    {
        $request = RestRequest::with([
            'filename' => 'hello',
            'content'  => "<?php\ndeclare(strict_types=1);\nfunction not_a_class(): void {}\n",
        ]);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('exactly one class', self::stringAt($response->data, 'error'));
    }

    public function test_push_file_returns_400_when_content_declares_more_than_one_class(): void
    {
        $request = RestRequest::with([
            'filename' => 'hello',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\nfinal class World {}\n",
        ]);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('Hello, World', self::stringAt($response->data, 'error'));
    }

    public function test_push_file_returns_400_when_the_class_collides_with_another_hooks_file(): void
    {
        $request = RestRequest::with([
            'filename' => 'new-file',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Shared {}\n",
        ]);

        $this->directory->method('listSlugs')->willReturn(['other-file']);
        $this->directory->method('read')->with('other-file')->willReturn(
            "<?php\ndeclare(strict_types=1);\nfinal class Shared {}\n",
        );
        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('other-file.php', self::stringAt($response->data, 'error'));
    }

    public function test_push_file_returns_400_when_the_class_collides_with_an_already_loaded_class(): void
    {
        // WP_Post is one of the global WP REST stubs already loaded for every test (see
        // tests/Stubs/WpRestStubs.php), standing in for a WP core or third-party plugin class
        // that's already declared by the time this request runs.
        $request = RestRequest::with([
            'filename' => 'hello',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n",
        ]);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('WordPress core or another plugin', self::stringAt($response->data, 'error'));
    }

    public function test_push_file_does_not_flag_a_collision_when_repushing_the_same_file_unchanged(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n";
        $request = RestRequest::with(['filename' => 'hello', 'content' => $content]);

        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn($content);
        $this->directory->expects($this->once())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(200, $response->status);
    }

    public function test_push_file_returns_500_when_the_directory_write_fails(): void
    {
        $request = RestRequest::with([
            'filename' => 'hello',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n",
        ]);

        $this->directory->method('write')->willThrowException(new \RuntimeException('disk full'));

        $response = $this->controller->push_file($request);

        $this->assertSame(500, $response->status);
    }

    // ── delete_file ─────────────────────────────────────────────────────────

    public function test_delete_file_removes_the_hook_file_and_returns_200(): void
    {
        $this->directory->expects($this->once())->method('delete')->with('content-filters')->willReturn(true);

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'content-filters']));

        $this->assertSame(200, $response->status);
        $this->assertSame(['filename' => 'content-filters', 'deleted' => true], $response->data);
    }

    public function test_delete_file_returns_404_when_the_hook_file_is_absent(): void
    {
        $this->directory->method('delete')->willReturn(false);

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'content-filters']));

        $this->assertSame(404, $response->status);
    }

    // The hooks-only isValidFilename override (last segment "index") must gate DELETE too,
    // not just PUT.
    public function test_delete_file_returns_400_for_an_index_slug(): void
    {
        $this->directory->expects($this->never())->method('delete');

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'content/index']));

        $this->assertSame(400, $response->status);
    }

    // ── push_batch (#236) ───────────────────────────────────────────────────
    //
    // The full matrix (staging/commit/abort, prune, the expectedRevision/collision checks
    // against the staged batch) lives once in ApiFilesControllerTest: push_batch() here is the
    // exact same AbstractFilesController code, not reimplemented per controller. These smoke
    // tests confirm HookFilesController is wired to it the same way, and that its own
    // isValidFilename() override (rejecting a last segment of "index") is honoured on both the
    // pushed files and the prune list, not just push_file()/delete_file().

    public function test_push_batch_stages_the_guarded_content_and_commits(): void
    {
        $this->directory->expects($this->once())
            ->method('stageWrite')
            ->with('content-filters', $this->stringContains("if (!defined('ABSPATH'))"));
        $this->directory->expects($this->once())->method('commitBatch');

        $request = RestRequest::with([
            'files' => [['content' => "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n", 'filename' => 'content-filters']],
        ]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(200, $response->status);
    }

    public function test_push_batch_returns_400_and_aborts_for_a_filename_whose_last_segment_is_index(): void
    {
        $this->directory->expects($this->never())->method('stageWrite');
        $this->directory->expects($this->once())->method('abortBatch');

        $request = RestRequest::with([
            'files' => [['content' => "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n", 'filename' => 'content/index']],
        ]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(400, $response->status);
    }

    public function test_push_batch_returns_400_and_aborts_for_an_index_slug_in_the_prune_list(): void
    {
        $this->directory->expects($this->never())->method('stageDelete');
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $request = RestRequest::with([
            'files' => [['content' => "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n", 'filename' => 'content-filters']],
            'prune' => ['content/index'],
        ]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(400, $response->status);
    }
}
