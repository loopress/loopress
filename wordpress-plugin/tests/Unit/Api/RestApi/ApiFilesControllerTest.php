<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Api\RestApi;

use Loopress\Tests\Stubs\RestRequest;
use Brain\Monkey\Functions;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Api\RestApi\ApiFilesController;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\MockObject\MockObject;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class ApiFilesControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private ApiDirectory&MockObject $directory;
    private ApiFilesController $controller;

    protected function setUp(): void
    {
        parent::setUp();

        $this->directory = $this->createMock(ApiDirectory::class);
        // The lock itself is AbstractFilesDirectory's concern (see ApiDirectoryTest); here it just runs the work.
        $this->directory->method('exclusively')->willReturnCallback(static fn (callable $work): mixed => $work());
        // Real default cap: an unstubbed mock int-return would be 0 and reject every push.
        $this->directory->method('maxFileBytes')->willReturn(512 * 1024);
        $this->controller = new ApiFilesController($this->directory);
        // list_files() reads RouteLoader's boot-time load-error option (US-5); no errors by
        // default, overridden per-test below where the error-badge behavior is under test.
        Functions\when('get_option')->justReturn([]);
    }

    // ── isValidFilename ──────────────────────────────────────────────────────

    public function test_isValidFilename_accepts_a_plain_kebab_case_name(): void
    {
        $this->assertTrue(ApiFilesController::isValidFilename('hello'));
        $this->assertTrue(ApiFilesController::isValidFilename('hello-world'));
    }

    public function test_isValidFilename_accepts_a_dynamic_segment(): void
    {
        $this->assertTrue(ApiFilesController::isValidFilename('invoice-pdf/[order_id]'));
        $this->assertTrue(ApiFilesController::isValidFilename('orders/[order_id]/items/[item_id]'));
    }

    // api/index.php is the anti-listing guard, and as a route it would claim '/', the
    // namespace discovery index: a root 'index' is refused, a nested one is the parent route.
    public function test_isValidFilename_rejects_a_root_index(): void
    {
        $this->assertFalse(ApiFilesController::isValidFilename('index'));
    }

    public function test_isValidFilename_accepts_a_nested_index(): void
    {
        $this->assertTrue(ApiFilesController::isValidFilename('orders/index'));
        $this->assertTrue(ApiFilesController::isValidFilename('index/index'));
        $this->assertTrue(ApiFilesController::isValidFilename('index/index.v2'));
        $this->assertTrue(ApiFilesController::isValidFilename('orders/[order_id]/index'));
    }

    public function test_isValidFilename_accepts_a_version_suffix_on_the_file_name_only(): void
    {
        foreach (['search.v2', 'orders/[order_id].v2', 'orders/index.v10'] as $name) {
            $this->assertTrue(ApiFilesController::isValidFilename($name), $name);
        }

        foreach (['index.v2', 'search.v0', 'search.v02', 'search.2', 'search.v2.v3', 'orders.v2/search', 'search..v2'] as $name) {
            $this->assertFalse(ApiFilesController::isValidFilename($name), $name);
        }
    }

    public function test_isValidFilename_rejects_path_traversal(): void
    {
        $this->assertFalse(ApiFilesController::isValidFilename('../../../wp-config'));
        $this->assertFalse(ApiFilesController::isValidFilename('invoice-pdf/..'));
    }

    public function test_isValidFilename_rejects_malformed_input(): void
    {
        $this->assertFalse(ApiFilesController::isValidFilename(''));
        $this->assertFalse(ApiFilesController::isValidFilename('/leading-slash'));
        $this->assertFalse(ApiFilesController::isValidFilename('trailing-slash/'));
        $this->assertFalse(ApiFilesController::isValidFilename('double//slash'));
        $this->assertFalse(ApiFilesController::isValidFilename('WITH_MAJ_ENDPOINT'));
        $this->assertFalse(ApiFilesController::isValidFilename('[not-a-word-char!]'));
        $this->assertFalse(ApiFilesController::isValidFilename(123));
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

    public function test_list_files_omits_the_error_field_for_a_file_absent_from_the_load_errors_option(): void
    {
        Functions\when('get_option')->justReturn(['some-other-file' => 'boom']);
        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn("<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n");

        $response = $this->controller->list_files();

        $this->assertArrayNotHasKey('error', self::arrayAt($response->data, 0));
    }

    public function test_list_files_flags_a_public_route(): void
    {
        $this->directory->method('listSlugs')->willReturn(['open', 'closed']);
        $this->directory->method('read')->willReturnMap([
            ['open', "<?php\ndeclare(strict_types=1);\n#[\\Loopress\\Api\\Attribute\\Permission(public: true)]\nfinal class Open { public function get(): array { return []; } }\n"],
            ['closed', "<?php\ndeclare(strict_types=1);\nfinal class Closed { public function get(): array { return []; } }\n"],
        ]);

        $response = $this->controller->list_files();

        $byName = array_column(self::arrayAt($response->data), null, 'filename');
        $this->assertTrue(self::at($byName, 'open', 'public'));
        $this->assertFalse(self::at($byName, 'closed', 'public'));
    }

    // A content hash of the file's own unguarded bytes (#234), the precondition `api push`
    // reads back as `expectedRevision`. Opaque to callers: only ever asserted for equality
    // here, never for a particular value.
    public function test_list_files_includes_a_revision_field(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn($content);

        $response = $this->controller->list_files();

        $this->assertSame(hash('sha256', $content), self::at($response->data, 0, 'revision'));
    }

    public function test_list_files_gives_two_files_with_identical_content_the_same_revision(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $this->directory->method('listSlugs')->willReturn(['hello', 'hello-again']);
        $this->directory->method('read')->willReturn($content);

        $response = $this->controller->list_files();

        $byName = array_column(self::arrayAt($response->data), 'revision', 'filename');
        $this->assertSame($byName['hello'], $byName['hello-again']);
    }

    // ── push_file ────────────────────────────────────────────────────────────

    public function test_push_file_returns_400_for_a_filename_the_register_routes_validate_callback_would_reject(): void
    {
        // register_routes()'s validate_callback normally rejects this before WP ever calls
        // push_file(), but that's not exercised by a direct call to the controller in these
        // unit tests: this covers the defense-in-depth re-check inside push_file() itself
        // (also what clears the path-injection finding a static analyzer raises otherwise,
        // since the validate_callback wiring elsewhere isn't visible to it).
        $request = RestRequest::with(['filename' => '../../../wp-config', 'content' => '<?php']);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
    }

    public function test_push_file_returns_413_when_content_exceeds_the_size_cap(): void
    {
        $this->directory = $this->createMock(ApiDirectory::class);
        // The lock itself is AbstractFilesDirectory's concern (see ApiDirectoryTest); here it just runs the work.
        $this->directory->method('exclusively')->willReturnCallback(static fn (callable $work): mixed => $work());
        $this->directory->method('maxFileBytes')->willReturn(100);
        $this->directory->expects($this->never())->method('write');
        $controller = new ApiFilesController($this->directory);

        $request  = RestRequest::with(['filename' => 'big', 'content' => str_repeat('x', 200)]);
        $response = $controller->push_file($request);

        $this->assertSame(413, $response->status);
        $this->assertStringContainsString('over the 100 byte limit', self::stringAt($response->data, 'error'));
    }

    // A 5 MB blob of "//x\n" is valid PHP and would previously reach token_get_all() / `php -l`,
    // where the memory it needs is an uncatchable E_ERROR (500), not a clean rejection (F20).
    public function test_push_file_returns_413_for_pathological_large_content_instead_of_fataling(): void
    {
        $this->directory->expects($this->never())->method('write');

        $request  = RestRequest::with(['filename' => 'huge', 'content' => str_repeat("//x\n", 5 * 256 * 1024)]);
        $response = $this->controller->push_file($request);

        $this->assertSame(413, $response->status);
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
        $this->assertFalse(self::at($response->data, 'public'));
    }

    // ── expectedRevision (#234) ─────────────────────────────────────────────

    public function test_push_file_returns_a_revision_in_the_success_response(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $request = RestRequest::with(['filename' => 'hello', 'content' => $content]);

        $response = $this->controller->push_file($request);

        $this->assertSame(200, $response->status);
        $this->assertSame(hash('sha256', $content), self::at($response->data, 'revision'));
    }

    public function test_push_file_writes_when_expectedRevision_matches_the_files_current_content(): void
    {
        $current = "<?php\ndeclare(strict_types=1);\nfinal class Hello { public function get(): array { return []; } }\n";
        $new     = "<?php\ndeclare(strict_types=1);\nfinal class Hello { public function get(): array { return ['ok' => true]; } }\n";
        $this->directory->method('read')->with('hello')->willReturn($current);
        $this->directory->expects($this->once())->method('write');

        $request = RestRequest::with([
            'filename'         => 'hello',
            'content'          => $new,
            'expectedRevision' => hash('sha256', $current),
        ]);

        $response = $this->controller->push_file($request);

        $this->assertSame(200, $response->status);
    }

    // Three shapes of "the write must be refused, and never reach directory()->write()", the
    // stale-revision (412), missing-file (412), and malformed-type (400) cases, previously three
    // separate but near-identical tests, consolidated to cut the boilerplate CI flagged as
    // duplication (each only differs in the current content, the expectedRevision sent, and the
    // resulting status/error substring).
    /** @return array<string, array{0: string, 1: null|string, 2: mixed, 3: string, 4: int}> */
    public static function rejectedExpectedRevisionCases(): array
    {
        return [
            'stale revision' => [
                "<?php\ndeclare(strict_types=1);\nfinal class Hello { public function get(): array { return []; } }\n",
                "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n",
                'not-the-current-revision',
                'changed on WordPress since it was last read',
                412,
            ],
            // No current content (the file doesn't exist yet) means there was nothing to
            // condition on: an expectedRevision sent for it anyway is a real mismatch, framed
            // the same as options' equivalent ("it no longer exists"), not treated as if no
            // precondition had been given.
            'missing file' => [
                "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n",
                null,
                'some-revision',
                'it no longer exists',
                412,
            ],
            // Unlike 'content' (a wrong type is silently (string)-cast), a malformed
            // expectedRevision must never be silently treated as absent: that would drop the
            // conditional-write precondition entirely, letting a stray non-string value bypass
            // #234's protection outright.
            'non-string revision' => [
                "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n",
                "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n",
                42,
                'expectedRevision',
                400,
            ],
        ];
    }

    #[DataProvider('rejectedExpectedRevisionCases')]
    public function test_push_file_rejects_the_write_when_expectedRevision_does_not_clear(
        string $content,
        ?string $currentContent,
        mixed $expectedRevision,
        string $expectedError,
        int $expectedStatus,
    ): void {
        $this->directory->method('read')->with('hello')->willReturn($currentContent);
        $this->directory->expects($this->never())->method('write');

        $request = RestRequest::with(['filename' => 'hello', 'content' => $content, 'expectedRevision' => $expectedRevision]);

        $response = $this->controller->push_file($request);

        $this->assertSame($expectedStatus, $response->status);
        $this->assertStringContainsString($expectedError, self::stringAt($response->data, 'error'));
    }

    public function test_push_file_writes_without_a_precondition_when_expectedRevision_is_absent(): void
    {
        // Regression guard: the directory's own read() must not even be consulted for the
        // precondition check when no expectedRevision was sent (a first push, an upsert
        // create), only for the pre-existing collision-detection read() call this test doesn't
        // trigger (no other slugs, no previous content under this same filename).
        $this->directory->method('read')->with('hello')->willReturn(null);
        $this->directory->expects($this->once())->method('write');

        $request = RestRequest::with([
            'filename' => 'hello',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n",
        ]);

        $response = $this->controller->push_file($request);

        $this->assertSame(200, $response->status);
    }

    public function test_push_file_reports_a_public_route_in_the_response(): void
    {
        $request = RestRequest::with([
            'filename' => 'open',
            'content'  => "<?php\ndeclare(strict_types=1);\nuse Loopress\\Api\\Attribute\\Permission;\n#[Permission(public: true)]\nfinal class Open { public function get(): array { return []; } }\n",
        ]);

        $response = $this->controller->push_file($request);

        $this->assertSame(200, $response->status);
        $this->assertTrue(self::at($response->data, 'public'));
    }

    public function test_push_file_returns_400_when_content_has_no_declare_strict_types(): void
    {
        $request = RestRequest::with(['filename' => 'hello', 'content' => "<?php\nfinal class Hello {}\n"]);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
    }

    // Regression coverage for the bug where a file with valid `declare(strict_types=1);` but
    // otherwise broken PHP syntax was written anyway (push_file only checked for the declare
    // line), and only failed later inside RouteLoader's own rest_api_init try/catch, silently,
    // with `api push` reporting success and `api list` showing the file as present.
    public function test_push_file_returns_400_when_content_has_invalid_php_syntax(): void
    {
        $request = RestRequest::with([
            'filename' => 'broken',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Broken {\n    public function get() {\n        return ['ok' => true]\n    }\n}\n",
        ]);

        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
        // Line 6 of the pushed file, not of the deployed one, which holds the guard too.
        $this->assertMatchesRegularExpression('/^File has invalid PHP syntax: PHP Parse error: syntax error, .+ on line 6$/', self::stringAt($response->data, 'error'));
    }

    /** @return array<string, array{string}> */
    public static function phpErrorSettings(): array
    {
        return [
            'errors logged'                        => ["display_errors=0\nlog_errors=1\n"],
            'errors displayed, after a blank line' => ["display_errors=1\nlog_errors=0\n"],
        ];
    }

    // PHP's parser accepts it, only `php -l` compiles the file and sees it.
    #[DataProvider('phpErrorSettings')]
    public function test_push_file_returns_400_with_the_reason_when_only_php_lint_refuses_the_file(string $ini): void
    {
        $this->directory->expects($this->never())->method('write');
        $iniDir = sys_get_temp_dir() . '/loopress-ini-' . uniqid();
        mkdir($iniDir);
        file_put_contents($iniDir . '/errors.ini', $ini);
        $previous = getenv('PHP_INI_SCAN_DIR');
        putenv('PHP_INI_SCAN_DIR=:' . $iniDir);

        try {
            $response = $this->controller->push_file(RestRequest::with([
                'filename' => 'twice',
                'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Twice {\n    public function get() {}\n    public function get() {}\n}\n",
            ]));
        } finally {
            putenv(false === $previous ? 'PHP_INI_SCAN_DIR' : 'PHP_INI_SCAN_DIR=' . $previous);
            unlink($iniDir . '/errors.ini');
            rmdir($iniDir);
        }

        $this->assertSame(400, $response->status);
        $this->assertMatchesRegularExpression('/^File has invalid PHP syntax: .*Fatal error: +Cannot redeclare Twice::get\(\) on line 5$/', self::stringAt($response->data, 'error'));
    }

    public function test_push_file_leaves_no_temporary_file_behind(): void
    {
        $pattern = sys_get_temp_dir() . '/loopress-api-*';
        $files   = static fn(): array => (array) glob($pattern);
        $before  = $files();

        $response = $this->controller->push_file(RestRequest::with($this->validFile()));

        // No 'syntax_check' => 'skipped': `php -l` ran and accepted the file.
        $this->assertSame(['filename', 'revision', 'public'], array_keys(self::arrayAt($response->data)));
        $this->assertSame([], array_diff($files(), $before));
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

    public function test_push_file_returns_400_when_the_class_collides_with_another_api_file(): void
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

    /** @return array<string, array{string, string}> */
    public static function sameRouteProvider(): array
    {
        return [
            'nested index pushed next to its flat twin' => ['orders/index', 'orders'],
            'flat file pushed next to its nested index' => ['orders', 'orders/index'],
        ];
    }

    #[DataProvider('sameRouteProvider')]
    public function test_push_file_returns_400_when_another_file_resolves_to_the_same_route(string $filename, string $existing): void
    {
        $request = RestRequest::with([
            'filename' => $filename,
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class Orders {}\n",
        ]);

        $this->directory->method('listSlugs')->willReturn([$existing]);
        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString("api/{$existing}.php", self::stringAt($response->data, 'error'));
        $this->assertStringContainsString('same route', self::stringAt($response->data, 'error'));
    }

    public function test_push_file_returns_400_when_the_class_collides_with_another_api_file_differing_only_by_case(): void
    {
        // PHP resolves class names case-insensitively (a real "Cannot redeclare class" fatal
        // would happen here too), so a collision that only differs by case must be caught the
        // same as an exact match.
        $request = RestRequest::with([
            'filename' => 'new-file',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class shared {}\n",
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
        // Regression: RouteLoader already ran earlier in this same request and required every
        // existing api/ file, so class_exists() alone can't tell "this file's own class,
        // already loaded" apart from a genuine third-party collision. Re-pushing a file whose
        // class was already loaded under its own previous content must not false-positive.
        $content = "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n";
        $request = RestRequest::with(['filename' => 'hello', 'content' => $content]);

        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn($content);
        $this->directory->expects($this->once())->method('write');

        $response = $this->controller->push_file($request);

        $this->assertSame(200, $response->status);
    }

    public function test_push_file_does_not_flag_a_collision_when_the_same_file_only_recases_its_class_name(): void
    {
        // Same false-positive risk as the unchanged-repush case above, but triggered by case
        // alone: the file's previous content declared `WP_Post`, already loaded by RouteLoader
        // this same request; a strict, case-sensitive self-exclusion check would fail to
        // recognize `wp_post` as "the same class" and wrongly report a collision.
        $request = RestRequest::with([
            'filename' => 'hello',
            'content'  => "<?php\ndeclare(strict_types=1);\nfinal class wp_post {}\n",
        ]);

        $this->directory->method('listSlugs')->willReturn(['hello']);
        $this->directory->method('read')->with('hello')->willReturn(
            "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n",
        );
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

    public function test_delete_file_removes_the_file_and_returns_200(): void
    {
        $this->directory->expects($this->once())->method('delete')->with('hello')->willReturn(true);

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'hello']));

        $this->assertSame(200, $response->status);
        $this->assertSame(['filename' => 'hello', 'deleted' => true], $response->data);
    }

    public function test_delete_file_returns_404_when_the_file_is_absent(): void
    {
        $this->directory->method('delete')->with('gone')->willReturn(false);

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'gone']));

        $this->assertSame(404, $response->status);
    }

    // Regression test for a CodeRabbit finding on PR #250: a lock failure used to escape as an
    // uncaught exception, which WordPress REST turns into a bare PHP fatal instead of JSON.
    public function test_every_writer_returns_a_json_500_when_the_directory_lock_fails(): void
    {
        $directory = $this->createMock(ApiDirectory::class);
        $directory->method('exclusively')->willThrowException(new \RuntimeException('Failed to lock api for writing.'));
        $directory->method('maxFileBytes')->willReturn(512 * 1024);
        $directory->expects($this->never())->method('write');
        $directory->expects($this->never())->method('delete');
        $controller = new ApiFilesController($directory);

        $responses = [
            $controller->push_file(RestRequest::with(['filename' => 'hello', 'content' => "<?php\nfinal class Hello {}\n"])),
            $controller->push_batch(RestRequest::with(['files' => [], 'prune' => ['stale']])),
            $controller->delete_file(RestRequest::with(['filename' => 'hello'])),
        ];

        foreach ($responses as $response) {
            $this->assertSame(500, $response->status);
            $this->assertSame(['error' => 'Failed to lock api for writing.'], $response->data);
        }
    }

    public function test_delete_file_returns_400_for_an_invalid_filename_without_touching_the_directory(): void
    {
        $this->directory->expects($this->never())->method('delete');

        $response = $this->controller->delete_file(RestRequest::with(['filename' => '../../wp-config']));

        $this->assertSame(400, $response->status);
    }

    public function test_delete_file_clears_a_stale_load_error_entry_for_the_removed_slug(): void
    {
        $this->directory->method('delete')->willReturn(true);
        Functions\when('get_option')->justReturn(['hello' => 'expected exactly one class declaration, found none', 'other' => 'boom']);
        Functions\expect('update_option')
            ->once()
            ->with('loopress_api_load_errors', ['other' => 'boom'], true)
            ->andReturn(true);

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'hello']));

        $this->assertSame(200, $response->status);
    }

    public function test_delete_file_does_not_write_the_option_when_there_is_no_stale_entry(): void
    {
        $this->directory->method('delete')->willReturn(true);
        Functions\when('get_option')->justReturn(['other' => 'boom']);
        Functions\expect('update_option')->never();

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'hello']));

        $this->assertSame(200, $response->status);
    }

    // ── push_batch (#236) ───────────────────────────────────────────────────

    /** @return array{content: string, filename: string} */
    private function validFile(string $filename = 'hello', string $className = 'Hello'): array
    {
        return ['content' => "<?php\ndeclare(strict_types=1);\nfinal class {$className} {}\n", 'filename' => $filename];
    }

    public function test_push_batch_returns_400_when_files_and_prune_are_both_missing(): void
    {
        $this->directory->expects($this->never())->method('beginBatch');

        $response = $this->controller->push_batch(RestRequest::with([]));

        $this->assertSame(400, $response->status);
    }

    public function test_push_batch_returns_400_when_files_and_prune_are_both_empty(): void
    {
        $this->directory->expects($this->never())->method('beginBatch');

        $response = $this->controller->push_batch(RestRequest::with(['files' => [], 'prune' => []]));

        $this->assertSame(400, $response->status);
    }

    // A prune-only batch (no local files, --prune removing server-side orphans) must not be
    // rejected just because 'files' is empty: only "neither files nor prune" is a genuine
    // no-op request. Regression test for a CodeRabbit finding on PR #243.
    public function test_push_batch_allows_an_empty_files_array_when_prune_is_not_empty(): void
    {
        $this->directory->expects($this->once())->method('beginBatch');
        $this->directory->expects($this->never())->method('stageWrite');
        $this->directory->expects($this->once())->method('stageDelete')->with('stale');
        $this->directory->expects($this->once())->method('commitBatch');

        $response = $this->controller->push_batch(RestRequest::with(['files' => [], 'prune' => ['stale']]));

        $this->assertSame(200, $response->status);
        $this->assertSame([], self::at($response->data, 'files'));
        $this->assertSame(['stale'], self::at($response->data, 'pruned'));
    }

    public function test_push_batch_returns_400_when_files_is_present_but_not_an_array(): void
    {
        $this->directory->expects($this->never())->method('beginBatch');

        $response = $this->controller->push_batch(RestRequest::with(['files' => 'not-an-array']));

        $this->assertSame(400, $response->status);
    }

    public function test_push_batch_returns_400_when_prune_is_present_but_not_an_array(): void
    {
        $this->directory->expects($this->never())->method('beginBatch');

        $response = $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile()], 'prune' => 'not-an-array']));

        $this->assertSame(400, $response->status);
    }

    // A filename staged for both push and prune in the same batch is ambiguous (whichever step
    // runs second wins on disk, but the response would report it under both 'files' and
    // 'pruned'): reject it outright. Regression test for a CodeRabbit finding on PR #243.
    public function test_push_batch_returns_400_when_a_filename_is_both_pushed_and_pruned(): void
    {
        $this->directory->expects($this->never())->method('beginBatch');

        $response = $this->controller->push_batch(RestRequest::with([
            'files' => [$this->validFile('hello', 'Hello')],
            'prune' => ['hello'],
        ]));

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('hello', self::stringAt($response->data, 'error'));
    }

    public function test_push_batch_stages_every_file_and_commits_once(): void
    {
        $this->directory->expects($this->once())->method('beginBatch');
        $this->directory->expects($this->exactly(2))->method('stageWrite')
            ->with($this->logicalOr('hello', 'world'), $this->anything());
        $this->directory->expects($this->once())->method('commitBatch');
        $this->directory->expects($this->never())->method('abortBatch');

        $request  = RestRequest::with(['files' => [$this->validFile('hello', 'Hello'), $this->validFile('world', 'World')]]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(200, $response->status);
        $this->assertCount(2, self::arrayAt($response->data, 'files'));
        $this->assertSame([], self::at($response->data, 'pruned'));
    }

    public function test_push_batch_commits_when_the_resulting_directory_is_within_the_total_budget(): void
    {
        $this->directory->method('listStagedSlugs')->willReturn(['hello', 'kept']);
        $this->directory->method('stagedFileSize')->willReturn(400);
        $this->directory->method('maxTotalBytes')->willReturn(800);
        $this->directory->expects($this->once())->method('commitBatch');
        $this->directory->expects($this->never())->method('abortBatch');

        $response = $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile()]]));

        $this->assertSame(200, $response->status);
    }

    public function test_push_batch_refuses_a_resulting_directory_over_the_total_budget_and_leaves_it_unchanged(): void
    {
        $this->directory->method('listStagedSlugs')->willReturn(['hello', 'kept']);
        $this->directory->method('stagedFileSize')->willReturn(401);
        $this->directory->method('maxTotalBytes')->willReturn(800);
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $response = $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile()]]));

        $this->assertSame(413, $response->status);
        $error = self::stringAt($response->data, 'error');
        $this->assertStringContainsString('802 bytes', $error);
        $this->assertStringContainsString('800 byte total budget', $error);
    }

    public function test_push_batch_honours_a_raised_total_budget(): void
    {
        // Same 802 byte directory as above, accepted once the loopress_max_files_total_bytes filter raises the budget.
        $this->directory->method('listStagedSlugs')->willReturn(['hello', 'kept']);
        $this->directory->method('stagedFileSize')->willReturn(401);
        $this->directory->method('maxTotalBytes')->willReturn(1000);
        $this->directory->expects($this->once())->method('commitBatch');

        $response = $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile()]]));

        $this->assertSame(200, $response->status);
    }

    public function test_push_batch_returns_a_revision_for_each_staged_file(): void
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $request = RestRequest::with(['files' => [['content' => $content, 'filename' => 'hello']]]);

        $response = $this->controller->push_batch($request);

        $this->assertSame(200, $response->status);
        $this->assertSame(hash('sha256', $content), self::at($response->data, 'files', 0, 'revision'));
    }

    public function test_push_batch_refuses_a_stale_revision_and_leaves_the_directory_unchanged(): void
    {
        $this->directory->method('readStaged')->with('hello')->willReturn("<?php\ndeclare(strict_types=1);\nfinal class EditedOnTheSite {}\n");
        $this->directory->expects($this->never())->method('stageWrite');
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $request  = RestRequest::with(['files' => [$this->validFile() + ['expectedRevision' => 'the-one-last-pulled']]]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(412, $response->status);
        $this->assertStringContainsString('changed on WordPress since it was last read', self::stringAt($response->data, 'error'));
    }

    public function test_push_batch_aborts_and_stops_staging_further_files_when_one_fails_validation(): void
    {
        $this->directory->expects($this->once())->method('beginBatch');
        // 'first' declares no class, so this fails before 'second' is ever reached.
        $this->directory->expects($this->never())->method('stageWrite');
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $request = RestRequest::with([
            'files' => [
                ['content' => "<?php\nfunction not_a_class(): void {}\n", 'filename' => 'first'],
                $this->validFile('second', 'Second'),
            ],
        ]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(400, $response->status);
    }

    public function test_push_batch_checks_a_collision_against_the_staged_batch_not_just_the_live_directory(): void
    {
        // Two files in the same batch both declaring class Shared: findCollision() must catch
        // this from listStagedSlugs()/readStaged(), the live directory is empty either way.
        $this->directory->method('listStagedSlugs')->willReturnOnConsecutiveCalls([], ['first']);
        $this->directory->method('readStaged')->willReturnMap([
            ['first', "<?php\ndeclare(strict_types=1);\nfinal class Shared {}\n"],
        ]);
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $request = RestRequest::with([
            'files' => [
                ['content' => "<?php\ndeclare(strict_types=1);\nfinal class Shared {}\n", 'filename' => 'first'],
                ['content' => "<?php\ndeclare(strict_types=1);\nfinal class Shared {}\n", 'filename' => 'second'],
            ],
        ]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('first.php', self::stringAt($response->data, 'error'));
    }

    public function test_push_batch_returns_400_and_aborts_for_an_invalid_prune_filename(): void
    {
        $this->directory->expects($this->never())->method('stageWrite');
        $this->directory->expects($this->never())->method('stageDelete');
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $request  = RestRequest::with(['files' => [$this->validFile()], 'prune' => ['../../wp-config']]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(400, $response->status);
    }

    public function test_push_batch_replaces_a_flat_route_by_its_nested_index_in_one_batch(): void
    {
        // The staged batch mirrors the live directory: 'orders' is listed until its prune is
        // staged, which has to happen before 'orders/index' runs its same-route check.
        $staged = ['orders'];
        $this->directory->method('stageDelete')->willReturnCallback(static function (string $slug) use (&$staged): void {
            $staged = array_values(array_diff($staged, [$slug]));
        });
        $this->directory->method('listStagedSlugs')->willReturnCallback(static function () use (&$staged): array {
            return $staged;
        });
        $this->directory->expects($this->once())->method('stageWrite')->with('orders/index', $this->anything());
        $this->directory->expects($this->once())->method('commitBatch');

        $request  = RestRequest::with(['files' => [$this->validFile('orders/index', 'Orders')], 'prune' => ['orders']]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(200, $response->status);
    }

    public function test_push_batch_lets_a_renamed_file_keep_the_class_its_pruned_predecessor_declared(): void
    {
        // A rename: 'old-name' is pruned and 'new-name' declares the same class. The loader
        // required 'old-name' when this request booted, so class_exists() is true (WP_Post stands
        // in for it): that is the file the batch removes, not WordPress core or another plugin.
        $content = "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n";
        $staged  = ['old-name'];
        $this->directory->method('stageDelete')->willReturnCallback(static function (string $slug) use (&$staged): void {
            $staged = array_values(array_diff($staged, [$slug]));
        });
        $this->directory->method('listStagedSlugs')->willReturnCallback(static function () use (&$staged): array {
            return $staged;
        });
        $this->directory->method('listSlugs')->willReturn(['old-name']);
        // Any file this request required stands for the one the loader required at boot.
        $this->directory->method('filePath')->willReturnMap([['old-name', __FILE__]]);
        $this->directory->method('read')->willReturnMap([['old-name', $content]]);
        $this->directory->expects($this->once())->method('stageWrite')->with('new-name', $this->anything());
        $this->directory->expects($this->once())->method('commitBatch');

        $request  = RestRequest::with(['files' => [['content' => $content, 'filename' => 'new-name']], 'prune' => ['old-name']]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(200, $response->status);
    }

    public function test_push_batch_still_refuses_a_class_loaded_from_outside_the_directory(): void
    {
        // 'other' declares WP_Post too, but PHP never required it: the loader skipped it because
        // WP_Post was loaded first (core, here the stubs).
        $this->directory->method('listSlugs')->willReturn(['other']);
        $this->directory->method('filePath')->willReturnMap([['other', __DIR__ . '/never-required.php']]);
        $this->directory->method('read')->willReturnMap([['other', "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n"]]);
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $request  = RestRequest::with(['files' => [['content' => "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n", 'filename' => 'hello']]]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('WordPress core or another plugin', self::stringAt($response->data, 'error'));
    }

    public function test_push_batch_stages_prune_deletions_and_commits_alongside_the_pushed_files(): void
    {
        $this->directory->expects($this->once())->method('stageWrite')->with('hello', $this->anything());
        $this->directory->expects($this->once())->method('stageDelete')->with('stale');
        $this->directory->expects($this->once())->method('commitBatch');

        $request  = RestRequest::with(['files' => [$this->validFile()], 'prune' => ['stale']]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(200, $response->status);
        $this->assertSame(['stale'], self::at($response->data, 'pruned'));
    }

    public function test_push_batch_clears_stale_load_errors_for_pruned_filenames(): void
    {
        Functions\when('get_option')->justReturn(['other' => 'boom', 'stale' => 'expected exactly one class declaration, found none']);
        Functions\expect('update_option')->once()->with('loopress_api_load_errors', ['other' => 'boom'], true)->andReturn(true);

        $request  = RestRequest::with(['files' => [$this->validFile()], 'prune' => ['stale']]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(200, $response->status);
    }

    public function test_push_batch_returns_500_and_aborts_when_commitBatch_fails(): void
    {
        $this->directory->method('commitBatch')->willThrowException(new \RuntimeException('disk full'));
        $this->directory->expects($this->once())->method('abortBatch');

        $request  = RestRequest::with(['files' => [$this->validFile()]]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(500, $response->status);
        $this->assertStringContainsString('disk full', self::stringAt($response->data, 'error'));
    }

    public function test_push_batch_returns_500_when_beginBatch_fails(): void
    {
        $this->directory->method('beginBatch')->willThrowException(new \RuntimeException('cannot prepare staging'));
        $this->directory->expects($this->never())->method('stageWrite');

        $request  = RestRequest::with(['files' => [$this->validFile()]]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(500, $response->status);
    }

    public function test_push_batch_returns_400_for_each_entry_missing_filename_or_content(): void
    {
        $this->directory->expects($this->once())->method('abortBatch');

        $request  = RestRequest::with(['files' => [['content' => '<?php']]]);
        $response = $this->controller->push_batch($request);

        $this->assertSame(400, $response->status);
    }

    // ── what a refusal says, and what does not hide the next file ─────────────

    public function test_a_filename_that_leaves_the_directory_is_refused_with_its_reason(): void
    {
        $request = RestRequest::with(['filename' => '../../../wp-config', 'content' => '<?php']);
        $this->directory->expects($this->never())->method('delete');

        $this->assertSame(['error' => 'Invalid filename'], $this->controller->push_file($request)->data);
        $this->assertSame(['error' => 'Invalid filename'], $this->controller->delete_file($request)->data);
    }

    public function test_deleting_an_absent_file_says_so(): void
    {
        $this->directory->method('delete')->willReturn(false);

        $response = $this->controller->delete_file(RestRequest::with(['filename' => 'gone']));

        $this->assertSame(404, $response->status);
        $this->assertSame(['error' => 'File not found'], $response->data);
    }

    public function test_list_files_reports_an_oversized_file_and_still_lists_the_others(): void
    {
        $limit   = 512 * 1024;
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $this->directory->method('listSlugs')->willReturn(['too-big', 'gone', 'at-the-limit', 'unknown-size']);
        $this->directory->method('fileSize')->willReturnMap([['too-big', $limit + 1], ['gone', null], ['at-the-limit', $limit], ['unknown-size', null]]);
        $this->directory->method('read')->willReturnMap([['too-big', $content], ['gone', null], ['at-the-limit', $content], ['unknown-size', $content]]);

        $files = self::arrayAt($this->controller->list_files()->data);

        $this->assertSame(['too-big', 'at-the-limit', 'unknown-size'], array_column($files, 'filename'));
        $this->assertSame(['filename' => 'too-big', 'error' => 'file is 524289 bytes, over the 524288 byte limit'], $files[0]);
        $this->assertSame([$content, $content], array_column($files, 'content'));
    }

    public function test_push_file_accepts_a_file_of_exactly_the_size_limit(): void
    {
        $content   = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $directory = $this->createMock(ApiDirectory::class);
        $directory->method('exclusively')->willReturnCallback(static fn (callable $work): mixed => $work());
        $directory->method('maxFileBytes')->willReturn(strlen($content));
        $directory->expects($this->once())->method('write');

        $response = (new ApiFilesController($directory))->push_file(RestRequest::with(['filename' => 'hello', 'content' => $content]));

        $this->assertSame(200, $response->status);
    }

    public function test_a_stale_revision_is_refused_with_both_revisions(): void
    {
        $live = "<?php\ndeclare(strict_types=1);\nfinal class EditedOnTheSite {}\n";
        $this->directory->method('read')->willReturn($live);

        $response = $this->controller->push_file(RestRequest::with($this->validFile() + ['expectedRevision' => 'old']));

        $this->assertSame(412, $response->status);
        $this->assertSame(
            '"hello.php" changed on WordPress since it was last read (expected revision "old", but its revision is now "' . hash('sha256', $live) . '"). Re-read the file and try again.',
            self::at($response->data, 'error'),
        );
    }

    // ── class collisions ─────────────────────────────────────────────────────

    public function test_push_file_finds_a_collision_past_the_files_it_skips(): void
    {
        $limit = 512 * 1024;
        $taken = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";
        $this->directory->method('listSlugs')->willReturn(['hello', 'too-big', 'gone', 'at-the-limit']);
        $this->directory->method('fileSize')->willReturnMap([['too-big', $limit + 1], ['gone', null], ['at-the-limit', $limit]]);
        // The loader skips 'too-big', so the class it declares is not taken.
        $this->directory->method('read')->willReturnMap([['hello', $taken], ['too-big', $taken], ['gone', null], ['at-the-limit', $taken]]);
        $this->directory->expects($this->never())->method('write');

        $response = $this->controller->push_file(RestRequest::with($this->validFile()));

        $this->assertSame(400, $response->status);
        $this->assertSame('Class Hello is already declared by api/at-the-limit.php', self::at($response->data, 'error'));
    }

    public function test_push_file_ignores_the_class_of_an_oversized_file(): void
    {
        $this->directory->method('listSlugs')->willReturn(['too-big']);
        $this->directory->method('fileSize')->willReturn(512 * 1024 + 1);
        $this->directory->method('read')->willReturnMap([['too-big', $this->validFile()['content']], ['hello', null]]);

        $this->assertSame(200, $this->controller->push_file(RestRequest::with($this->validFile()))->status);
    }

    public function test_push_file_counts_the_class_of_a_file_whose_size_is_unknown(): void
    {
        $this->directory->method('listSlugs')->willReturn(['other']);
        $this->directory->method('fileSize')->willReturn(null);
        $this->directory->method('read')->willReturnMap([['other', $this->validFile()['content']]]);

        $this->assertSame(400, $this->controller->push_file(RestRequest::with($this->validFile()))->status);
    }

    // Autoloading it would run code of another plugin in the middle of a push.
    public function test_push_file_never_autoloads_the_pushed_class(): void
    {
        $asked = [];
        $spy   = static function (string $className) use (&$asked): void {
            $asked[] = $className;
        };
        spl_autoload_register($spy);
        try {
            $response = $this->controller->push_file(RestRequest::with($this->validFile('hello', 'NeverLoadedByAPush')));
        } finally {
            spl_autoload_unregister($spy);
        }

        $this->assertSame(200, $response->status);
        $this->assertNotContains('NeverLoadedByAPush', $asked);
    }

    // ── push_batch, entry by entry ───────────────────────────────────────────

    public function test_push_batch_never_writes_to_the_live_directory(): void
    {
        $this->directory->expects($this->once())->method('stageWrite');
        $this->directory->expects($this->never())->method('write');

        $this->assertSame(200, $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile()]]))->status);
    }

    public function test_push_batch_names_every_filename_both_pushed_and_pruned(): void
    {
        $response = $this->controller->push_batch(RestRequest::with([
            'files' => [$this->validFile('one'), $this->validFile('two'), $this->validFile('three')],
            'prune' => ['three', 'one'],
        ]));

        $this->assertSame(400, $response->status);
        $this->assertSame('Cannot push and prune the same filename in one batch: one, three', self::at($response->data, 'error'));
    }

    /** @return array<string, array{array<string, mixed>, string}> */
    public static function refusedBatches(): array
    {
        $content = "<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n";

        return [
            'no filename'                  => [['files' => [['content' => $content]]], 'Each file needs a string "filename" and "content".'],
            'no content'                   => [['files' => [['filename' => 'hello']]], 'Each file needs a string "filename" and "content".'],
            'a revision that is no string' => [['files' => [['filename' => 'hello', 'content' => $content, 'expectedRevision' => 12]]], '"hello": if present, "expectedRevision" must be a string.'],
            'a pruned path'                => [['prune' => ['../../wp-config']], 'Invalid filename to prune: ../../wp-config'],
            'a pruned number'              => [['prune' => [12]], 'Invalid filename to prune: int'],
        ];
    }

    /** @param array<string, mixed> $params */
    #[DataProvider('refusedBatches')]
    public function test_push_batch_refuses_a_malformed_entry_and_says_why(array $params, string $error): void
    {
        $this->directory->expects($this->once())->method('abortBatch');
        $this->directory->expects($this->never())->method('commitBatch');

        $response = $this->controller->push_batch(RestRequest::with($params));

        $this->assertSame(400, $response->status);
        $this->assertSame($error, self::at($response->data, 'error'));
    }

    /** @return array<string, array{int, int}> size of the known file, expected status */
    public static function budgets(): array
    {
        return ['exactly the budget' => [800, 200], 'one byte over' => [801, 413]];
    }

    #[DataProvider('budgets')]
    public function test_push_batch_counts_a_file_of_unknown_size_as_nothing(int $size, int $status): void
    {
        $this->directory->method('listStagedSlugs')->willReturn(['vanished', 'kept']);
        $this->directory->method('stagedFileSize')->willReturnMap([['vanished', null], ['kept', $size]]);
        $this->directory->method('maxTotalBytes')->willReturn(800);

        $this->assertSame($status, $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile()]]))->status);
    }

    public function test_push_batch_reads_the_staged_size_not_the_live_one(): void
    {
        // Over the limit once staged, so the loader will skip it: its class is free.
        $this->directory->method('listStagedSlugs')->willReturn(['other']);
        $this->directory->method('stagedFileSize')->willReturn(512 * 1024 + 1);
        $this->directory->method('fileSize')->willReturn(10);
        $this->directory->method('readStaged')->willReturnMap([['other', $this->validFile()['content']], ['hello', null]]);
        $this->directory->method('maxTotalBytes')->willReturn(8 * 1024 * 1024);

        $this->assertSame(200, $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile()]]))->status);
    }

    /** @return array<string, array{array<string, string>, array<string, string>, int}> paths, contents, status */
    public static function liveFilesDeclaringWpPost(): array
    {
        $wpPost  = "<?php\ndeclare(strict_types=1);\nfinal class WP_Post {}\n";
        $another = "<?php\ndeclare(strict_types=1);\nfinal class Another {}\n";
        // Any file this process required stands for one the loader required at boot.
        $required = __FILE__;
        $skipped  = dirname(__DIR__, 4) . '/phpunit.xml';

        return [
            'on the server, but PHP never required it' => [['a' => $skipped], ['a' => $wpPost], 400],
            'required, but it declares another class'  => [['a' => $required], ['a' => $another], 400],
            'required, after a file PHP skipped'       => [['a' => $skipped, 'b' => $required], ['a' => $another, 'b' => $wpPost], 200],
        ];
    }

    /**
     * @param array<string, string> $paths
     * @param array<string, string> $contents
     */
    #[DataProvider('liveFilesDeclaringWpPost')]
    public function test_push_batch_only_moves_a_class_that_a_live_file_loaded(array $paths, array $contents, int $status): void
    {
        $this->directory->method('listSlugs')->willReturn(array_keys($paths));
        $this->directory->method('filePath')->willReturnCallback(static fn (string $slug): string => $paths[$slug]);
        $this->directory->method('read')->willReturnCallback(static fn (string $slug): ?string => $contents[$slug] ?? null);

        $response = $this->controller->push_batch(RestRequest::with(['files' => [$this->validFile('moved', 'WP_Post')]]));

        $this->assertSame($status, $response->status);
    }

    // ── version suffix ───────────────────────────────────────────────────────

    public function test_push_file_refuses_two_files_resolving_to_the_same_version_and_path(): void
    {
        Functions\when('get_option')->justReturn('loopress-api/v1');
        $this->directory->method('listSlugs')->willReturn(['search']);

        $response = $this->controller->push_file(RestRequest::with($this->validFile('search.v1', 'SearchOne')));

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('resolve to the same route', (string) json_encode($response->get_data()));
    }

    public function test_push_file_accepts_another_version_of_a_path(): void
    {
        $this->restServer(['wp/v2']);
        $this->directory->method('listSlugs')->willReturn(['search']);

        $this->assertSame(200, $this->controller->push_file(RestRequest::with($this->validFile('search.v2', 'SearchTwo')))->status);
    }

    public function test_push_file_refuses_a_version_whose_namespace_another_plugin_registered(): void
    {
        $this->restServer(['loopress-api/v2']);

        $response = $this->controller->push_file(RestRequest::with($this->validFile('search.v2', 'SearchTwo')));

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('already registered on this site', (string) json_encode($response->get_data()));
    }

    public function test_push_file_refuses_a_version_resolving_to_the_reserved_namespace(): void
    {
        Functions\when('get_option')->justReturn('loopress/v2');

        $response = $this->controller->push_file(RestRequest::with($this->validFile('search.v1', 'SearchOne')));

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('reserved', (string) json_encode($response->get_data()));
    }

    /** @param list<string> $namespaces whose routes are not Loopress's */
    private function restServer(array $namespaces): void
    {
        Functions\when('get_option')->justReturn('loopress-api/v1');
        Functions\when('rest_get_server')->justReturn(new readonly class($namespaces) {
            /** @param list<string> $namespaces */
            public function __construct(private array $namespaces) {}

            /** @return list<string> */
            public function get_namespaces(): array
            {
                return $this->namespaces;
            }

            /** @return array<string, list<array<string, mixed>>> */
            public function get_routes(string $name): array
            {
                return ["/{$name}/other" => [[]]];
            }
        });
    }
}
