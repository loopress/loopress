<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Apps;

use Brain\Monkey\Functions;
use Loopress\Apps\AppsController;
use Loopress\Apps\AppsDiagnostics;
use Loopress\Apps\Infrastructure\AppStore;
use Loopress\Apps\Infrastructure\AppsDirectory;
use Loopress\Shared\Narrow;
use Loopress\Tests\Stubs\FakeLockWpdb;
use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\MockObject\Stub;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class AppsControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private AppsDirectory&MockObject $directory;
    private AppStore&MockObject $store;
    private AppsDiagnostics&Stub $diagnostics;
    private AppsController $controller;
    private FakeLockWpdb $wpdb;

    protected function setUp(): void
    {
        parent::setUp();

        $this->directory   = $this->createMock(AppsDirectory::class);
        $this->store       = $this->createMock(AppStore::class);
        $this->diagnostics = $this->createStub(AppsDiagnostics::class);
        $this->controller  = new AppsController($this->directory, $this->store, $this->diagnostics);

        // The named lock around commit and delete: granted unless a test says otherwise.
        $this->wpdb      = new FakeLockWpdb();
        $GLOBALS['wpdb'] = $this->wpdb;

        // put_asset() reads a filterable per-file size cap; default is "no filter changed it".
        Functions\when('apply_filters')->alias(static fn (string $hook, mixed $value = null): mixed => $value);
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['wpdb']);
        parent::tearDown();
    }

    private const string HASH_JS  = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    private const string HASH_CSS = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    // base64 is the asset transport encoding these endpoints speak, not obfuscation.
    private function b64(string $raw): string
    {
        return base64_encode($raw);
    }

    /** @return array<string, mixed> */
    private function validManifestBody(): array
    {
        return [
            'buildId'       => '9f2a1c7b4e10',
            'routing'       => 'hash',
            'mountSelector' => '#loopress-app-search',
            'entry'         => ['scripts' => ['assets/index-x.js'], 'styles' => ['assets/index-y.css']],
            'files'         => [
                ['path' => 'assets/index-x.js', 'sha256' => self::HASH_JS, 'size' => 10],
                ['path' => 'assets/index-y.css', 'sha256' => self::HASH_CSS, 'size' => 20],
            ],
        ];
    }

    // ── list_apps ───────────────────────────────────────────────────────────

    public function test_list_apps_merges_directory_names_with_store_records(): void
    {
        $this->directory->method('listAppNames')->willReturn(['portal', 'search']);
        $this->store->method('all')->willReturn([
            'search' => [
                'buildId'    => 'abc123def456',
                'routing'    => 'hash',
                'deployedAt' => '2026-08-30T12:00:00+00:00',
                'files'      => [['path' => 'a.js', 'size' => 10], ['path' => 'b.js', 'size' => 20]],
            ],
        ]);

        $response = $this->controller->list_apps();
        $byName   = array_column(self::arrayAt($response->data), null, 'name');

        $this->assertSame(200, $response->status);
        $this->assertTrue(self::at($byName, 'search', 'committed'));
        $this->assertSame(2, self::at($byName, 'search', 'fileCount'));
        $this->assertSame(30, self::at($byName, 'search', 'totalBytes'));
        $this->assertSame('abc123def456', self::at($byName, 'search', 'buildId'));

        $this->assertFalse(self::at($byName, 'portal', 'committed'));
        $this->assertSame(0, self::at($byName, 'portal', 'fileCount'));
        $this->assertNull(self::at($byName, 'portal', 'buildId'));
    }

    // ── get_manifest ────────────────────────────────────────────────────────

    public function test_get_manifest_returns_404_when_no_committed_build(): void
    {
        $this->store->method('get')->with('search')->willReturn(null);

        $response = $this->controller->get_manifest(RestRequest::with(['name' => 'search']));

        $this->assertSame(404, $response->status);
    }

    public function test_get_manifest_returns_the_stored_record(): void
    {
        $this->store->method('get')->with('search')->willReturn([
            'buildId'       => 'abc123def456',
            'routing'       => 'hash',
            'mountSelector' => '#loopress-app-search',
            'crossOrigin'   => 'same-origin',
            'entry'         => ['scripts' => ['assets/index-x.js'], 'styles' => []],
            'files'         => [['path' => 'assets/index-x.js', 'sha256' => self::HASH_JS, 'size' => 10]],
        ]);

        $response = $this->controller->get_manifest(RestRequest::with(['name' => 'search']));

        $this->assertSame(200, $response->status);
        $this->assertSame('same-origin', self::at($response->data, 'crossOrigin'), 'pull must get it back, or it drops it locally');
        $this->assertSame('search', self::at($response->data, 'name'));
        $this->assertSame('abc123def456', self::at($response->data, 'buildId'));
        $this->assertSame('#loopress-app-search', self::at($response->data, 'mountSelector'));
        $this->assertCount(1, self::arrayAt($response->data, 'files'));
    }

    public function test_get_manifest_reports_whether_the_files_on_disk_still_match(): void
    {
        $this->store->method('get')->with('search')->willReturn([
            'buildId' => 'abc123def456',
            'files'   => [['path' => 'assets/index-x.js', 'sha256' => self::HASH_JS, 'size' => 10]],
        ]);
        $this->directory->method('listAssets')->willReturn([
            'assets/index-x.js' => ['sha256' => self::HASH_CSS, 'size' => 10],
        ]);

        $response = $this->controller->get_manifest(RestRequest::with(['name' => 'search']));

        $this->assertFalse(self::at($response->data, 'intact'));
    }

    public function test_get_manifest_does_not_trust_a_requested_policy_an_older_record_never_confirmed(): void
    {
        $this->store->method('get')->with('search')->willReturn([
            'buildId'     => 'abc123def456',
            'crossOrigin' => 'same-origin',
            'files'       => [],
        ]);
        $this->directory->method('listAssets')->willReturn([]);

        $response = $this->controller->get_manifest(RestRequest::with(['name' => 'search']));

        $this->assertFalse(self::at($response->data, 'crossOriginApplied'));
    }

    // ── get_asset ───────────────────────────────────────────────────────────

    public function test_get_asset_returns_404_when_the_file_is_absent(): void
    {
        $this->directory->method('readAsset')->with('search', 'assets/missing.js')->willReturn(null);

        $response = $this->controller->get_asset(RestRequest::with(['name' => 'search', 'path' => 'assets/missing.js']));

        $this->assertSame(404, $response->status);
    }

    public function test_get_asset_returns_base64_encoded_contents(): void
    {
        $this->directory->method('readAsset')->with('search', 'assets/x.css')->willReturn('body{}');

        $response = $this->controller->get_asset(RestRequest::with(['name' => 'search', 'path' => 'assets/x.css']));

        $this->assertSame(200, $response->status);
        $this->assertSame('base64', self::at($response->data, 'encoding'));
        $this->assertSame($this->b64('body{}'), self::at($response->data, 'content'));
    }

    public function test_get_asset_rejects_a_traversal_attempt_in_the_app_name(): void
    {
        $this->directory->expects($this->never())->method('readAsset');

        $response = $this->controller->get_asset(RestRequest::with(['name' => '../etc', 'path' => 'assets/x.js']));

        $this->assertSame(400, $response->status);
    }

    // ── put_asset ───────────────────────────────────────────────────────────

    public function test_put_asset_rejects_an_invalid_app_name(): void
    {
        $this->directory->expects($this->never())->method('writeAsset');

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'Bad_Name', 'path' => 'assets/x.js', 'content' => $this->b64('x'), 'encoding' => 'base64',
        ]));

        $this->assertSame(400, $response->status);
    }

    public function test_put_asset_rejects_an_unsafe_asset_path(): void
    {
        $this->directory->expects($this->never())->method('writeAsset');

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => '../evil.js', 'content' => $this->b64('x'), 'encoding' => 'base64',
        ]));

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('Unsafe', self::stringAt($response->data, 'error'));
    }

    public function test_put_asset_rejects_a_non_base64_encoding(): void
    {
        $this->directory->expects($this->never())->method('writeAsset');

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => 'assets/x.js', 'content' => 'x', 'encoding' => 'gzip',
        ]));

        $this->assertSame(400, $response->status);
    }

    public function test_put_asset_rejects_content_that_is_not_valid_base64(): void
    {
        $this->directory->expects($this->never())->method('writeAsset');

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => 'assets/x.js', 'content' => '!!! not base64 !!!', 'encoding' => 'base64',
        ]));

        $this->assertSame(400, $response->status);
    }

    public function test_put_asset_rejects_a_file_over_the_size_cap(): void
    {
        Functions\when('apply_filters')->justReturn(4);
        $this->directory->expects($this->never())->method('writeAsset');

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => 'assets/x.js', 'content' => $this->b64('ten-bytes!'), 'encoding' => 'base64',
        ]));

        $this->assertSame(413, $response->status);
    }

    public function test_put_asset_writes_the_decoded_bytes_and_reports_the_size(): void
    {
        $this->directory->expects($this->once())
            ->method('writeAsset')
            ->with('search', 'assets/x.js', 'console.log(1)');

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => 'assets/x.js', 'content' => $this->b64('console.log(1)'), 'encoding' => 'base64',
        ]));

        $this->assertSame(200, $response->status);
        $this->assertSame(14, self::at($response->data, 'size'));
    }

    public function test_put_asset_returns_400_when_the_directory_refuses_the_write(): void
    {
        $this->directory->method('writeAsset')->willThrowException(new \RuntimeException('disk full'));

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => 'assets/x.js', 'content' => $this->b64('x'), 'encoding' => 'base64',
        ]));

        $this->assertSame(400, $response->status);
    }

    // ── commit ──────────────────────────────────────────────────────────────

    public function test_commit_rejects_an_invalid_app_name(): void
    {
        $this->store->expects($this->never())->method('put');

        $response = $this->controller->commit(RestRequest::with(['name' => 'Bad_Name']));

        $this->assertSame(400, $response->status);
    }

    public function test_commit_returns_400_for_a_malformed_manifest(): void
    {
        $this->store->expects($this->never())->method('put');

        // A well-formed request object, but the body has none of the manifest fields.
        $response = $this->controller->commit(RestRequest::with(['name' => 'search']));

        $this->assertSame(400, $response->status);
        $this->assertStringContainsString('Invalid manifest', self::stringAt($response->data, 'error'));
    }

    public function test_commit_returns_409_when_a_declared_asset_was_never_uploaded(): void
    {
        $this->directory->method('listAssets')->with('search')->willReturn([]);
        $this->store->expects($this->never())->method('put');

        $request = RestRequest::with($this->validManifestBody());
        $request->set_param('name', 'search');

        $response = $this->controller->commit($request);

        $this->assertSame(409, $response->status);
        $this->assertSame('incomplete_upload', self::at($response->data, 'code'));
        $this->assertStringContainsString('not uploaded', self::stringAt($response->data, 'error'));
    }

    public function test_commit_returns_409_when_an_uploaded_asset_hash_does_not_match(): void
    {
        $this->directory->method('listAssets')->with('search')->willReturn([
            'assets/index-x.js'  => ['sha256' => str_repeat('9', 64), 'size' => 10],
            'assets/index-y.css' => ['sha256' => self::HASH_CSS, 'size' => 20],
        ]);
        $this->store->expects($this->never())->method('put');

        $request = RestRequest::with($this->validManifestBody());
        $request->set_param('name', 'search');

        $response = $this->controller->commit($request);

        $this->assertSame(409, $response->status);
        $this->assertStringContainsString('re-upload', self::stringAt($response->data, 'error'));
    }

    public function test_commit_flips_the_store_record_once_every_asset_is_present(): void
    {
        $this->directory->method('listAssets')->with('search')->willReturn([
            'assets/index-x.js'  => ['sha256' => self::HASH_JS, 'size' => 10],
            'assets/index-y.css' => ['sha256' => self::HASH_CSS, 'size' => 20],
        ]);
        $this->store->method('get')->with('search')->willReturn(null);

        $captured = null;
        $this->store->expects($this->once())
            ->method('put')
            ->with('search', $this->callback(function (array $record) use (&$captured): bool {
                $captured = $record;
                return true;
            }));

        $request = RestRequest::with($this->validManifestBody());
        $request->set_param('name', 'search');

        $response = $this->controller->commit($request);

        $this->assertSame(200, $response->status);
        $this->assertSame('9f2a1c7b4e10', self::at($response->data, 'buildId'));
        $this->assertSame(2, self::at($response->data, 'fileCount'));
        $this->assertNotNull($captured);
        $this->assertSame('9f2a1c7b4e10', $captured['buildId']);
        $this->assertIsString($captured['deployedAt']);
        $this->assertCount(2, self::arrayAt($captured, 'files'));
    }

    public function test_commit_keeps_the_previous_generation_files_and_drops_older_ones(): void
    {
        $body = [
            'buildId'       => '9f2a1c7b4e10',
            'routing'       => 'hash',
            'mountSelector' => '#loopress-app-search',
            'entry'         => ['scripts' => ['assets/new.js'], 'styles' => []],
            'files'         => [['path' => 'assets/new.js', 'sha256' => self::HASH_JS, 'size' => 10]],
        ];

        $this->directory->method('listAssets')->with('search')->willReturn([
            'assets/new.js'     => ['sha256' => self::HASH_JS, 'size' => 10],
            'assets/old.js'     => ['sha256' => str_repeat('7', 64), 'size' => 8],
            'assets/ancient.js' => ['sha256' => str_repeat('6', 64), 'size' => 6],
        ]);
        // The build we are replacing referenced assets/old.js: keep it one generation.
        $this->store->method('get')->with('search')->willReturn([
            'files' => [['path' => 'assets/old.js', 'sha256' => str_repeat('7', 64), 'size' => 8]],
        ]);

        $removed = [];
        $this->directory->method('removeAsset')->willReturnCallback(
            static function (string $name, string $path) use (&$removed): void {
                $removed[] = $path;
            }
        );

        $request = RestRequest::with($body);
        $request->set_param('name', 'search');

        $response = $this->controller->commit($request);

        $this->assertSame(200, $response->status);
        $this->assertSame(['assets/ancient.js'], $removed);
        $this->assertContains('assets/ancient.js', self::arrayAt($response->data, 'removed'));
    }

    public function test_recommitting_the_live_build_keeps_its_grace_files(): void
    {
        $files = [['path' => 'assets/new.js', 'sha256' => self::HASH_JS, 'size' => 10]];
        $body  = [
            'buildId'       => '9f2a1c7b4e10',
            'routing'       => 'hash',
            'mountSelector' => '#loopress-app-search',
            'entry'         => ['scripts' => ['assets/new.js'], 'styles' => []],
            'files'         => $files,
        ];
        $older = [['path' => 'assets/old.js', 'sha256' => str_repeat('7', 64), 'size' => 8]];

        $this->directory->method('listAssets')->with('search')->willReturn([
            'assets/new.js' => ['sha256' => self::HASH_JS, 'size' => 10],
            'assets/old.js' => ['sha256' => str_repeat('7', 64), 'size' => 8],
        ]);
        // The live build is this same one: the build before it keeps its grace files.
        $this->store->method('get')->with('search')->willReturn(['files' => $files, 'previousManifest' => $older]);
        $stored = [];
        $this->store->method('put')->willReturnCallback(
            static function (string $name, array $record) use (&$stored): void {
                $stored = $record;
            }
        );
        $this->directory->expects($this->never())->method('removeAsset');

        $request = RestRequest::with($body);
        $request->set_param('name', 'search');

        $response = $this->controller->commit($request);

        $this->assertSame(200, $response->status);
        $this->assertSame($older, $stored['previousManifest'] ?? null);
    }

    // ── delete_app ──────────────────────────────────────────────────────────

    public function test_delete_app_returns_404_when_the_app_is_unknown(): void
    {
        $this->directory->method('hasApp')->with('search')->willReturn(false);
        $this->store->method('get')->with('search')->willReturn(null);
        $this->directory->expects($this->never())->method('deleteApp');

        $response = $this->controller->delete_app(RestRequest::with(['name' => 'search']));

        $this->assertSame(404, $response->status);
    }

    public function test_delete_app_removes_the_bundle_and_forgets_the_record(): void
    {
        $this->directory->method('hasApp')->with('search')->willReturn(true);
        $this->store->method('get')->with('search')->willReturn(null);

        $this->directory->expects($this->once())->method('deleteApp')->with('search');
        $this->store->expects($this->once())->method('forget')->with('search');

        $response = $this->controller->delete_app(RestRequest::with(['name' => 'search']));

        $this->assertSame(200, $response->status);
        $this->assertTrue(self::at($response->data, 'deleted'));
    }

    public function test_commit_applies_and_echoes_the_crossOrigin_policy(): void
    {
        $this->directory->method('listAssets')->willReturn([
            'assets/index-x.js'  => ['sha256' => self::HASH_JS, 'size' => 10],
            'assets/index-y.css' => ['sha256' => self::HASH_CSS, 'size' => 20],
        ]);
        $this->directory->expects($this->once())->method('writeCrossOriginPolicy')->with('search', 'same-origin')->willReturn(true);

        $request = RestRequest::with(['crossOrigin' => 'same-origin'] + $this->validManifestBody());
        $request->set_param('name', 'search');

        $response = $this->controller->commit($request);

        $this->assertSame(200, $response->status);
        $this->assertSame('same-origin', self::at($response->data, 'crossOrigin'));
    }

    public function test_commit_does_not_echo_a_crossOrigin_policy_it_could_not_apply(): void
    {
        $this->directory->method('listAssets')->willReturn([
            'assets/index-x.js'  => ['sha256' => self::HASH_JS, 'size' => 10],
            'assets/index-y.css' => ['sha256' => self::HASH_CSS, 'size' => 20],
        ]);
        $this->directory->method('writeCrossOriginPolicy')->willReturn(false); // site-owned .htaccess

        $request = RestRequest::with(['crossOrigin' => 'same-origin'] + $this->validManifestBody());
        $request->set_param('name', 'search');

        $response = $this->controller->commit($request);

        $this->assertSame(200, $response->status);
        $this->assertNull(self::at($response->data, 'crossOrigin'));
    }

    public function test_commit_keeps_the_previous_build_files_when_the_crossOrigin_write_fails(): void
    {
        $this->directory->method('listAssets')->willReturn([
            'assets/index-x.js'  => ['sha256' => self::HASH_JS, 'size' => 10],
            'assets/index-y.css' => ['sha256' => self::HASH_CSS, 'size' => 20],
            'assets/ancient.js'  => ['sha256' => str_repeat('6', 64), 'size' => 6],
        ]);
        $this->directory->method('writeCrossOriginPolicy')->willThrowException(new \RuntimeException('disk full'));
        $this->directory->expects($this->never())->method('removeAsset');
        $this->store->expects($this->never())->method('put');

        $request = RestRequest::with(['crossOrigin' => 'same-origin'] + $this->validManifestBody());
        $request->set_param('name', 'search');

        $this->assertSame(500, $this->controller->commit($request)->status);
    }

    // ── what the CLI reads ──────────────────────────────────────────────────

    public function test_get_manifest_answers_the_whole_stored_record_and_intact_when_the_disk_matches(): void
    {
        $record = [
            'buildId'            => 'abc123def456',
            'routing'            => 'history',
            'mountSelector'      => '#root',
            'crossOrigin'        => 'same-origin',
            'crossOriginApplied' => true,
            'entry'              => ['scripts' => ['a.js'], 'styles' => ['b.css']],
            'files'              => [
                ['path' => 'a.js', 'sha256' => self::HASH_JS, 'size' => 10],
                ['path' => 'b.css', 'sha256' => self::HASH_CSS, 'size' => 20],
            ],
        ];
        $this->store->method('get')->willReturn($record);
        $this->directory->method('listAssets')->willReturn([
            'a.js'  => ['sha256' => self::HASH_JS, 'size' => 10],
            'b.css' => ['sha256' => self::HASH_CSS, 'size' => 20],
        ]);

        $response = $this->controller->get_manifest(RestRequest::with(['name' => 'search']));

        $this->assertSame(200, $response->status);
        $expected = ['name' => 'search', 'intact' => true] + $record;
        $actual   = self::arrayAt($response->data);
        ksort($expected);
        ksort($actual);
        $this->assertSame($expected, $actual);
    }

    public function test_get_manifest_of_a_record_with_only_a_build_id_answers_empty_defaults(): void
    {
        $this->store->method('get')->willReturn(['buildId' => 'abc123def456']);
        $this->directory->method('listAssets')->willReturn([]);

        $data = $this->controller->get_manifest(RestRequest::with(['name' => 'search']))->data;

        $this->assertSame('hash', self::at($data, 'routing'));
        $this->assertSame(['scripts' => [], 'styles' => []], self::at($data, 'entry'));
        $this->assertSame([], self::at($data, 'files'));
        $this->assertTrue(self::at($data, 'crossOriginApplied'), 'no policy asked, nothing left to apply');
    }

    public function test_refusals_name_the_problem_and_the_path(): void
    {
        $errorOf = static fn(\WP_REST_Response $response): mixed => self::at($response->data, 'error');
        $badName = RestRequest::with(['name' => 'Bad_Name', 'path' => 'assets/x.js']);
        $target  = ['name' => 'search', 'path' => 'assets/x.js'];

        $this->assertSame('Unsafe or unsupported asset path: Bad_Name/assets/x.js', $errorOf($this->controller->get_asset($badName)));
        $this->assertSame('Invalid app name', $errorOf($this->controller->put_asset($badName)));
        $this->assertSame('Invalid app name', $errorOf($this->controller->commit($badName)));
        // Valid base64 on purpose: the encoding is what is refused.
        $this->assertSame('Only base64 encoding is supported', $errorOf($this->controller->put_asset(RestRequest::with(['content' => $this->b64('x'), 'encoding' => 'gzip'] + $target))));

        $malformed = Narrow::string($errorOf($this->controller->commit(RestRequest::with(['buildId' => 'nope'] + $target))));
        $this->assertStringStartsWith('Invalid manifest: ', $malformed);
        $this->assertGreaterThan(strlen('Invalid manifest: '), strlen($malformed), 'the reason follows');
    }

    public function test_an_asset_exactly_at_the_size_cap_is_written_whatever_the_case_of_its_encoding(): void
    {
        Functions\when('apply_filters')->justReturn(4);
        $this->directory->expects($this->once())->method('writeAsset')->with('search', 'assets/x.js', 'four');

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => 'assets/x.js', 'content' => $this->b64('four'), 'encoding' => 'BASE64',
        ]));

        $this->assertSame(['path' => 'assets/x.js', 'size' => 4], $response->data);
    }

    public function test_put_asset_returns_400_when_the_directory_refuses_the_path(): void
    {
        $this->directory->method('writeAsset')->willThrowException(new \InvalidArgumentException('outside the app folder'));

        $response = $this->controller->put_asset(RestRequest::with([
            'name' => 'search', 'path' => 'assets/x.js', 'content' => $this->b64('x'), 'encoding' => 'base64',
        ]));

        $this->assertSame([400, ['error' => 'outside the app folder']], [$response->status, $response->data]);
    }

    public function test_get_asset_and_delete_answer_what_they_acted_on(): void
    {
        $this->directory->method('readAsset')->willReturn('body{}');
        $this->directory->method('hasApp')->willReturn(true);

        $this->assertSame('assets/x.css', self::at($this->controller->get_asset(RestRequest::with(['name' => 'search', 'path' => 'assets/x.css']))->data, 'path'));
        $this->assertSame(['name' => 'search', 'deleted' => true], $this->controller->delete_app(RestRequest::with(['name' => 'search']))->data);
    }

    // Two files on each side: every file of the new and of the previous build stays, every older
    // one goes.
    public function test_commit_keeps_all_files_of_two_builds_and_reports_all_the_removed_ones(): void
    {
        $file   = static fn(string $path, string $hash): array => ['path' => $path, 'sha256' => str_repeat($hash, 64), 'size' => 1];
        $onDisk = [];
        foreach (['old1.js' => '1', 'old2.js' => '2', 'older1.js' => '3', 'older2.js' => '4'] as $path => $hash) {
            $onDisk[$path] = ['sha256' => str_repeat($hash, 64), 'size' => 1];
        }
        $onDisk['assets/index-x.js']  = ['sha256' => self::HASH_JS, 'size' => 10];
        $onDisk['assets/index-y.css'] = ['sha256' => self::HASH_CSS, 'size' => 20];
        $this->directory->method('listAssets')->willReturn($onDisk);
        $this->store->method('get')->willReturn(['files' => [$file('old1.js', '1'), $file('old2.js', '2')]]);

        $request = RestRequest::with($this->validManifestBody());
        $request->set_param('name', 'search');
        $response = $this->controller->commit($request);

        $this->assertSame([
            'name'        => 'search',
            'buildId'     => '9f2a1c7b4e10',
            'fileCount'   => 2,
            'crossOrigin' => null,
            'removed'     => ['older1.js', 'older2.js'],
        ], $response->data);
    }

    public function test_the_lock_name_differs_per_database_and_fits_mysql_limit(): void
    {
        $this->directory->method('hasApp')->willReturn(true);
        $commit = RestRequest::with($this->validManifestBody());
        $commit->set_param('name', 'search');
        // A long table prefix would not fit the 64 characters of a lock name as it is.
        $this->wpdb->prefix = str_repeat('p', 60) . '_';

        $this->controller->commit($commit);
        $this->wpdb->dbname = 'other';
        $this->controller->commit($commit);

        preg_match_all("/GET_LOCK\('([^']+)'/", implode("\n", $this->wpdb->queries), $names);
        $this->assertCount(2, array_unique($names[1]));
        $this->assertLessThanOrEqual(64, strlen($names[1][0]));
    }

    public function test_commit_and_delete_hold_the_named_lock_and_release_it(): void
    {
        $name = 'loopress_apps_' . hash('xxh3', 'wordpress.wp_');
        $lock = [
            "SELECT GET_LOCK('{$name}', 10)",
            "SELECT RELEASE_LOCK('{$name}')",
        ];
        $this->directory->method('hasApp')->willReturn(true);
        // Read again once the lock is held, whatever this request loaded before.
        $this->store->expects($this->exactly(2))->method('refresh')->willReturnCallback(function (): void {
            $this->assertStringContainsString('GET_LOCK', (string) end($this->wpdb->queries));
        });

        // Refused (409, nothing uploaded): the lock is released all the same.
        $commit = RestRequest::with($this->validManifestBody());
        $commit->set_param('name', 'search');
        $this->assertSame(409, $this->controller->commit($commit)->status);
        $this->assertSame($lock, $this->wpdb->queries);

        $this->assertSame(200, $this->controller->delete_app(RestRequest::with(['name' => 'search']))->status);
        $this->assertSame([...$lock, ...$lock], $this->wpdb->queries);
    }

    public function test_commit_and_delete_answer_503_and_change_nothing_when_the_lock_is_held(): void
    {
        $this->wpdb->lockResult = '0';
        $this->directory->method('hasApp')->willReturn(true);
        $this->directory->expects($this->never())->method('writeCrossOriginPolicy');
        $this->directory->expects($this->never())->method('deleteApp');
        $this->store->expects($this->never())->method('put');
        $this->store->expects($this->never())->method('forget');

        $commit = RestRequest::with($this->validManifestBody());
        $commit->set_param('name', 'search');

        $this->assertSame(503, $this->controller->commit($commit)->status);
        $this->assertSame(503, $this->controller->delete_app(RestRequest::with(['name' => 'search']))->status);
    }
}
