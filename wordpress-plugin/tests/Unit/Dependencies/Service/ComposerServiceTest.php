<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies\Service;

use Brain\Monkey\Functions;
use Loopress\Dependencies\Infrastructure\ComposerRunner;
use Loopress\Dependencies\Infrastructure\LoopressEnvironment;
use Loopress\Dependencies\Infrastructure\PackagistClient;
use Loopress\Dependencies\Service\ComposerService;
use Loopress\Dependencies\Service\LibraryCollisionDetector;
use Loopress\Tests\Stubs\FakeHttpClient;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;
use Loopress\Tests\Unit\DigsIntoArrays;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class ComposerServiceTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private LoopressEnvironment&MockObject $environment;
    private ComposerRunner&MockObject $runner;
    private PackagistClient&MockObject $packagist;
    private FakeHttpClient $httpClient;
    private ComposerService $service;

    protected function setUp(): void
    {
        parent::setUp();
        // File modifications allowed by default; the DISALLOW_FILE_MODS case overrides this.
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_get_environment_type')->justReturn('local');

        $this->environment    = $this->createMock(LoopressEnvironment::class);
        $this->runner   = $this->createMock(ComposerRunner::class);
        $this->runner->method('exclusively')->willReturnCallback(static fn (callable $change): mixed => $change());
        $this->packagist = $this->createMock(PackagistClient::class);
        $this->httpClient = new FakeHttpClient();

        // Default: vendor/ not publicly reachable. getDiagnostics() tests that don't care
        // about the exposure check override this via Functions\when()/willReturn().
        $this->httpClient->willReturn(new Response(404));
        Functions\when('get_transient')->justReturn(false);
        Functions\when('set_transient')->justReturn(true);
        Functions\when('content_url')->justReturn('https://example.test/wp-content/loopress/vendor/composer/installed.json');

        $this->service = new ComposerService(
            $this->environment,
            $this->runner,
            $this->packagist,
            $this->httpClient,
            new LibraryCollisionDetector(),
        );
    }

    // Another change waits for a read too: between writing the manifest and cleaning up, a sync must
    // be the only one, or it installs another's manifest and restores over it.
    public function test_sync_writes_the_manifest_only_once_it_holds_the_lock(): void
    {
        $held   = ['message' => 'held', 'output' => '', 'composerJson' => '', 'composerLock' => null, 'removed' => [], 'lockDrift' => []];
        $runner = $this->createMock(ComposerRunner::class);
        $runner->expects($this->once())->method('exclusively')->willReturn($held);
        $runner->expects($this->never())->method('run');
        $this->environment->expects($this->never())->method('writeComposerJson');
        $this->environment->expects($this->never())->method('stageManagedDir');

        $service = new ComposerService($this->environment, $runner, $this->packagist, $this->httpClient, new LibraryCollisionDetector());

        $this->assertSame($held, $service->sync([], null, false));
    }

    // ── ensureInitialized (lib/ autoload dump-autoload) ──────────────────────
    // Exercised through getInstalled(), one of ensureInitialized()'s three callers: it's a
    // private method, its effect (does it trigger dump-autoload?) is what matters here, not
    // the internal call.

    public function test_getInstalled_triggers_a_dump_autoload_when_lib_autoload_was_just_migrated(): void
    {
        $this->environment->method('readComposerJson')->willReturn([]);
        $this->environment->method('needsLibAutoloadDump')->willReturn(true);

        $this->runner->expects($this->once())->method('run')->with(['dump-autoload']);

        $this->service->getInstalled();
    }

    public function test_getInstalled_does_not_trigger_a_dump_autoload_when_nothing_was_migrated(): void
    {
        $this->environment->method('readComposerJson')->willReturn([]);
        $this->environment->method('needsLibAutoloadDump')->willReturn(false);

        $this->runner->expects($this->never())->method('run');

        $this->service->getInstalled();
    }

    public function test_getInstalled_survives_a_failed_dump_autoload(): void
    {
        // getInstalled()/getDiagnostics()/getJson() don't wrap this call in a try/catch the
        // way requirePackage()/repair()/etc. do: a failed migration dump-autoload must never
        // turn a plain read into an uncaught exception.
        $this->environment->method('readComposerJson')->willReturn([]);
        $this->environment->method('needsLibAutoloadDump')->willReturn(true);
        $this->runner->method('run')->willThrowException(new \RuntimeException('lock held'));

        $this->assertSame([], $this->service->getInstalled());
    }

    // ── getInstalled ─────────────────────────────────────────────────────────

    public function test_getInstalled_returns_empty_when_no_require(): void
    {
        $this->environment->method('readComposerJson')->willReturn([]);
        $this->assertSame([], $this->service->getInstalled());
    }

    public function test_getInstalled_falls_back_to_constraint_without_lock_file(): void
    {
        $this->environment->method('readComposerJson')->willReturn([
            'require' => [
                'guzzlehttp/guzzle' => '^7.0',
                'monolog/monolog'   => '^3.0',
            ],
        ]);
        $this->environment->method('readComposerLock')->willReturn(null);

        $result = $this->service->getInstalled();

        $this->assertCount(2, $result);
        $this->assertSame('guzzlehttp/guzzle', $result[0]['name']);
        $this->assertSame('^7.0', $result[0]['version']);
        $this->assertSame('^7.0', $result[0]['constraint']);
        $this->assertSame('monolog/monolog', $result[1]['name']);
    }

    public function test_getInstalled_reports_exact_locked_versions(): void
    {
        $this->environment->method('readComposerJson')->willReturn([
            'require' => ['guzzlehttp/guzzle' => '^7.0'],
        ]);
        // wp_json_encode() isn't available in this unit test (WordPress isn't loaded); this is
        // just building a fixture string, not runtime plugin code.
        $this->environment->method('readComposerLock')->willReturn(json_encode([
            'packages' => [
                ['name' => 'guzzlehttp/guzzle', 'version' => '7.8.1'],
            ],
        ]));

        $result = $this->service->getInstalled();

        $this->assertSame('7.8.1', $result[0]['version']);
        $this->assertSame('^7.0', $result[0]['constraint']);
    }

    public function test_getInstalled_lists_require_dev_after_require_flagged_dev(): void
    {
        $this->environment->method('readComposerJson')->willReturn([
            'require'     => ['guzzlehttp/guzzle' => '^7.0'],
            'require-dev' => ['psr/log' => '^3.0'],
        ]);
        $this->environment->method('readComposerLock')->willReturn(null);

        $result = $this->service->getInstalled();

        $this->assertSame(['guzzlehttp/guzzle', 'psr/log'], array_column($result, 'name'));
        $this->assertSame([false, true], array_column($result, 'dev'));
    }

    // ── getJson ──────────────────────────────────────────────────────────────

    public function test_getJson_returns_raw_composer_json(): void
    {
        $this->environment->method('readComposerJsonRaw')->willReturn('{"name":"demo/site"}');
        $this->assertSame('{"name":"demo/site"}', $this->service->getJson());
    }

    public function test_getJson_returns_null_when_missing(): void
    {
        $this->environment->method('readComposerJsonRaw')->willReturn(null);
        $this->assertNull($this->service->getJson());
    }

    // ── getVersions ──────────────────────────────────────────────────────────

    public function test_getVersions_delegates_to_packagist(): void
    {
        $expected = [['version' => '7.8.0', 'php_compatible' => true, 'php_constraint' => '>=7.2.5']];
        $this->packagist->expects($this->once())->method('getVersions')->with('guzzlehttp/guzzle')->willReturn($expected);

        $this->assertSame($expected, $this->service->getVersions('guzzlehttp/guzzle'));
    }

    // ── requirePackage ────────────────────────────────────────────────────────

    public function test_requirePackage_runs_composer_and_returns_output(): void
    {
        $this->runner->method('run')
            ->with(['require', 'guzzlehttp/guzzle:^7.0'])
            ->willReturn(['exit_code' => 0, 'output' => 'Package installed.']);

        $output = $this->service->requirePackage('guzzlehttp/guzzle', '^7.0');
        $this->assertSame('Package installed.', $output);
    }

    public function test_requirePackage_throws_runtime_exception_on_composer_failure(): void
    {
        $this->runner->method('run')->willReturn([
            'exit_code' => 1,
            'output'    => 'Could not find package.',
        ]);

        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('Could not find package.');
        $this->service->requirePackage('bad/package', '^1.0');
    }

    // ── removePackage ─────────────────────────────────────────────────────────

    public function test_removePackage_runs_composer_and_returns_output(): void
    {
        $this->runner->method('run')
            ->with(['remove', 'guzzlehttp/guzzle'])
            ->willReturn(['exit_code' => 0, 'output' => 'Package removed.']);

        $output = $this->service->removePackage('guzzlehttp/guzzle');
        $this->assertSame('Package removed.', $output);
    }

    // ── repair ───────────────────────────────────────────────────────────────

    public function test_repair_runs_composer_install(): void
    {
        $this->runner->method('run')
            ->with(['install'])
            ->willReturn(['exit_code' => 0, 'output' => 'Nothing to install.']);

        $output = $this->service->repair();
        $this->assertSame('Nothing to install.', $output);
    }

    // ── getDiagnostics ────────────────────────────────────────────────────────

    public function test_getDiagnostics_no_issues_when_platform_matches(): void
    {
        $this->environment->method('readComposerJson')->willReturn([
            'config' => ['platform' => ['php' => PHP_VERSION]],
        ]);

        $result = $this->service->getDiagnostics();

        $this->assertSame(PHP_VERSION, $result['php_version']);
        $this->assertSame(PHP_VERSION, $result['platform_php']);
        $this->assertEmpty($result['issues']);
    }

    public function test_getDiagnostics_reports_a_pin_above_the_server(): void
    {
        $this->environment->method('readComposerJson')->willReturn([
            'config' => ['platform' => ['php' => '99.0.0']],
        ]);

        $result = $this->service->getDiagnostics();

        $this->assertCount(1, $result['issues']);
        $this->assertSame('platform_php_above_server', $result['issues'][0]['code']);
    }

    public function test_getDiagnostics_is_silent_on_a_pin_below_the_server(): void
    {
        $this->environment->method('readComposerJson')->willReturn([
            'config' => ['platform' => ['php' => '5.6.0']],
        ]);

        $result = $this->service->getDiagnostics();

        $this->assertEmpty($result['issues']);
    }

    public function test_getDiagnostics_is_silent_without_a_pin(): void
    {
        $this->environment->method('readComposerJson')->willReturn([]);

        $result = $this->service->getDiagnostics();

        $this->assertEmpty($result['issues']);
        $this->assertNull($result['platform_php']);
    }

    public function test_getDiagnostics_reports_vendor_publicly_accessible(): void
    {
        $this->environment->method('readComposerJson')->willReturn([
            'config' => ['platform' => ['php' => PHP_VERSION]],
        ]);
        $this->httpClient->willReturn(new Response(200, [], '{"packages":[]}'));

        $result = $this->service->getDiagnostics();

        $this->assertCount(1, $result['issues']);
        $this->assertSame('vendor_publicly_accessible', $result['issues'][0]['code']);
    }

    // ── audit ─────────────────────────────────────────────────────────────────

    public function test_audit_returns_empty_on_clean_result(): void
    {
        $this->runner->method('run')
            ->with(['audit'], ['--format' => 'json'])
            ->willReturn([
                'exit_code' => 0,
                'output'    => '{"advisories":{},"abandoned":{}}',
            ]);

        $result = $this->service->audit();
        $this->assertEmpty($result['advisories']);
        $this->assertEmpty($result['abandoned']);
    }

    public function test_audit_handles_non_json_preamble(): void
    {
        $this->runner->method('run')->willReturn([
            'exit_code' => 1,
            'output'    => 'Some preamble text{"advisories":{"pkg":[]},"abandoned":{}}',
        ]);

        $result = $this->service->audit();
        $this->assertSame(['pkg' => []], $result['advisories']);
    }

    public function test_audit_throws_on_fatal_exit_code(): void
    {
        $this->runner->method('run')->willReturn([
            'exit_code' => 2,
            'output'    => 'Fatal error',
        ]);

        $this->expectException(\RuntimeException::class);
        $this->service->audit();
    }

    // ── getOutdated ──────────────────────────────────────────────────────────

    public function test_getOutdated_filters_packages_already_up_to_date(): void
    {
        $this->runner->method('run')
            ->with(['outdated'], ['--direct' => true, '--format' => 'json'])
            ->willReturn([
                'exit_code' => 0,
                'output'    => json_encode([
                    'installed' => [
                        ['name' => 'guzzlehttp/guzzle', 'version' => '7.8.0', 'latest' => '7.9.0'],
                        ['name' => 'monolog/monolog', 'version' => '3.0.0', 'latest' => '3.0.0'],
                    ],
                ]),
            ]);

        $result = $this->service->getOutdated();

        $this->assertCount(1, $result);
        $this->assertSame([
            'name'    => 'guzzlehttp/guzzle',
            'version' => '7.8.0',
            'latest'  => '7.9.0',
        ], $result[0]);
    }

    public function test_getOutdated_returns_empty_when_everything_is_current(): void
    {
        $this->runner->method('run')->willReturn([
            'exit_code' => 0,
            'output'    => '{"installed":[]}',
        ]);

        $this->assertSame([], $this->service->getOutdated());
    }

    public function test_getOutdated_handles_non_json_preamble(): void
    {
        $this->runner->method('run')->willReturn([
            'exit_code' => 0,
            'output'    => 'Some preamble text{"installed":[{"name":"a/b","version":"1.0.0","latest":"1.1.0"}]}',
        ]);

        $result = $this->service->getOutdated();
        $this->assertCount(1, $result);
    }

    public function test_getOutdated_throws_on_nonzero_exit_code(): void
    {
        $this->runner->method('run')->willReturn([
            'exit_code' => 1,
            'output'    => 'Fatal error',
        ]);

        $this->expectException(\RuntimeException::class);
        $this->service->getOutdated();
    }

    // ── sync ──────────────────────────────────────────────────────────────────

    /** applyScaffold is exercised directly in LoopressEnvironmentTest; here it's the identity. */
    private function stubScaffoldIdentity(): void
    {
        $this->environment->method('applyScaffold')->willReturnArgument(0);
    }

    public function test_sync_renders_plugins_into_wpackagist_requires_and_maps_latest(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn([
            'require' => ['wpackagist-plugin/old' => '1.0.0', 'monolog/monolog' => '^3.0'],
        ]);
        $this->environment->method('readComposerLock')->willReturn(null);
        $this->environment->method('managedDirExists')->willReturn(false);
        $this->environment->method('readComposerJsonRaw')->willReturn('{}');

        $written = null;
        $this->environment->method('writeComposerJson')
            ->willReturnCallback(function (array $json) use (&$written): void {
                $written = $json;
            });

        $this->runner->method('run')->with(['update'])->willReturn(['exit_code' => 0, 'output' => 'ok']);

        $this->service->sync(['plugins' => ['woocommerce' => '9.4.2', 'wordpress-seo' => 'latest']], null, false);

        // plugins section replaces every wpackagist-plugin/*; libraries untouched (no section).
        $this->assertNotNull($written);
        $this->assertSame('9.4.2', self::at($written, 'require', 'wpackagist-plugin/woocommerce'));
        $this->assertSame('*', self::at($written, 'require', 'wpackagist-plugin/wordpress-seo'));
        $this->assertArrayNotHasKey('wpackagist-plugin/old', self::arrayAt($written, 'require'));
        $this->assertSame('^3.0', self::at($written, 'require', 'monolog/monolog'));
    }

    public function test_sync_writes_libraries_dev_as_require_dev_and_keeps_it_out_of_require(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => ['monolog/monolog' => '^3.0'], 'require-dev' => ['old/dev' => '^1.0']]);
        $this->environment->method('managedDirExists')->willReturn(false);
        $this->environment->method('readComposerJsonRaw')->willReturn('{}');

        $written = null;
        $this->environment->method('writeComposerJson')
            ->willReturnCallback(function (array $json) use (&$written): void {
                $written = $json;
            });

        $this->runner->method('run')->with(['update'])->willReturn(['exit_code' => 0, 'output' => 'ok']);

        // The CLI sends require-dev in `libraries` too, for a plugin from before `librariesDev`.
        $this->service->sync(['libraries' => ['monolog/monolog' => '^3.0', 'phpunit/phpunit' => '^11.0'], 'librariesDev' => ['phpunit/phpunit' => '^11.0']], null, false);

        $this->assertNotNull($written);
        $this->assertSame('^11.0', self::at($written, 'require-dev', 'phpunit/phpunit'));
        $this->assertArrayNotHasKey('old/dev', self::arrayAt($written, 'require-dev'));
        $this->assertArrayNotHasKey('phpunit/phpunit', self::arrayAt($written, 'require'));
        $this->assertSame('^3.0', self::at($written, 'require', 'monolog/monolog'));
    }

    /** @return array<string, array{string}> */
    public static function nonLocalEnvironmentTypes(): array
    {
        return ['development' => ['development'], 'staging' => ['staging'], 'production' => ['production']];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('nonLocalEnvironmentTypes')]
    public function test_sync_refuses_require_dev_unless_the_site_is_local(string $type): void
    {
        Functions\when('wp_get_environment_type')->justReturn($type);
        $this->environment->expects($this->never())->method('writeComposerJson');

        $this->expectException(\InvalidArgumentException::class);
        $this->expectExceptionMessage('"' . $type . '"');

        $this->service->sync(['libraries' => ['phpunit/phpunit' => '^11.0'], 'librariesDev' => ['phpunit/phpunit' => '^11.0']], null, false);
    }

    public function test_sync_without_require_dev_is_unaffected_by_the_environment_type(): void
    {
        Functions\when('wp_get_environment_type')->justReturn('production');
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $written = null;
        $this->environment->method('writeComposerJson')
            ->willReturnCallback(function (array $json) use (&$written): void {
                $written = $json;
            });
        $this->runner->method('run')->willReturn(['exit_code' => 0, 'output' => 'ok']);

        $this->service->sync(['libraries' => ['monolog/monolog' => '^3.0'], 'librariesDev' => []], null, false);

        $this->assertNotNull($written);
    }

    public function test_sync_always_runs_update_never_install_and_never_writes_the_client_lock(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('managedDirExists')->willReturn(false);
        $this->environment->method('readComposerJsonRaw')->willReturn('{}');
        $this->environment->method('readComposerLock')->willReturnOnConsecutiveCalls(
            '{"packages":[{"name":"wpackagist-plugin/gone"}]}', // previous
            '{"packages":[]}',                                  // resolved by `composer update`
        );

        // A .with(['install']) call would fail this expectation: the client lock must never
        // reach `composer install`.
        $this->runner->expects($this->once())->method('run')->with(['update'])
            ->willReturn(['exit_code' => 0, 'output' => 'ok']);
        // The client-supplied lock is advisory: on the success path nothing writes composer.lock
        // (Composer's own `update` does), so this is never called.
        $this->environment->expects($this->never())->method('writeComposerLock');

        $result = $this->service->sync(['plugins' => []], '{"packages":[{"name":"other/pkg","version":"1.0.0"}]}', false);
        $this->assertSame(['wpackagist-plugin/gone'], $result['removed']);
    }

    public function test_sync_fails_when_a_removed_plugin_left_its_folder(): void
    {
        $root = sys_get_temp_dir() . '/loopress-leftover-' . uniqid();
        mkdir($root . '/plugins/gone', 0777, true);
        mkdir($root . '/loopress', 0777, true);

        try {
            $this->stubScaffoldIdentity();
            $this->environment->method('getLoopressDir')->willReturn($root . '/loopress/');
            $this->environment->method('readComposerJson')->willReturn([
                'require' => [],
                'extra'   => ['installer-paths' => ['../plugins/{$name}/' => ['type:wordpress-plugin']]],
            ]);
            $this->environment->method('managedDirExists')->willReturn(false);
            $this->environment->method('readComposerLock')->willReturnOnConsecutiveCalls(
                '{"packages":[{"name":"wpackagist-plugin/gone","type":"wordpress-plugin"}]}',
                '{"packages":[]}',
            );
            $this->runner->method('run')->willReturn(['exit_code' => 0, 'output' => 'Removing wpackagist-plugin/gone']);

            $this->expectException(\RuntimeException::class);
            $this->expectExceptionMessageMatches('#wpackagist-plugin/gone: \S*/plugins/gone\n#');
            $this->service->sync(['plugins' => []], null, false);
        } finally {
            rmdir($root . '/plugins/gone');
            rmdir($root . '/plugins');
            rmdir($root . '/loopress');
            rmdir($root);
        }
    }

    public function test_sync_keeps_failing_on_a_folder_an_earlier_sync_left(): void
    {
        $root = sys_get_temp_dir() . '/loopress-pending-' . uniqid();
        mkdir($root . '/plugins/gone', 0777, true);

        try {
            $this->stubScaffoldIdentity();
            $this->environment->method('getLoopressDir')->willReturn($root . '/loopress/');
            $this->environment->method('readComposerJson')->willReturn(['require' => []]);
            $this->environment->method('managedDirExists')->willReturn(false);
            // The lock no longer names the package: only the pending file still knows it.
            $this->environment->method('readComposerLock')->willReturn('{"packages":[]}');
            $this->environment->method('readPendingRemovals')->willReturn(['wpackagist-plugin/gone' => $root . '/plugins/gone']);
            $this->environment->expects($this->once())->method('writePendingRemovals')
                ->with(['wpackagist-plugin/gone' => $root . '/plugins/gone']);
            $this->runner->method('run')->willReturn(['exit_code' => 0, 'output' => '']);

            $this->expectException(\RuntimeException::class);
            $this->expectExceptionMessageMatches('#wpackagist-plugin/gone: #');
            $this->service->sync(['plugins' => []], null, false);
        } finally {
            rmdir($root . '/plugins/gone');
            rmdir($root . '/plugins');
            rmdir($root);
        }
    }

    public function test_sync_reports_lock_drift_between_the_client_lock_and_the_resolved_lock(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('managedDirExists')->willReturn(false);
        $this->environment->method('readComposerJsonRaw')->willReturn('{}');
        $this->environment->method('readComposerLock')->willReturnOnConsecutiveCalls(
            null, // previous (server had no lock)
            '{"packages":[{"name":"a/b","version":"1.5.0"},{"name":"e/f","version":"3.0.0"}]}', // resolved
        );
        $this->runner->method('run')->willReturn(['exit_code' => 0, 'output' => 'ok']);

        $clientLock = '{"packages":[{"name":"a/b","version":"1.0.0"},{"name":"c/d","version":"2.0.0"}]}';
        $result     = $this->service->sync(['plugins' => []], $clientLock, false);

        $this->assertSame([
            ['name' => 'a/b', 'from' => '1.0.0', 'to' => '1.5.0'], // bumped
            ['name' => 'c/d', 'from' => '2.0.0', 'to' => null],    // dropped
            ['name' => 'e/f', 'from' => null, 'to' => '3.0.0'],    // added
        ], $result['lockDrift']);
    }

    public function test_sync_reports_no_lock_drift_when_the_client_sent_no_lock(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('managedDirExists')->willReturn(false);
        $this->environment->method('readComposerJsonRaw')->willReturn('{}');
        $this->environment->method('readComposerLock')->willReturn(null);
        $this->runner->method('run')->willReturn(['exit_code' => 0, 'output' => 'ok']);

        $result = $this->service->sync(['plugins' => []], null, false);
        $this->assertSame([], $result['lockDrift']);
    }

    public function test_sync_throws_unmanaged_when_folder_exists_and_not_forced(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('readComposerLock')->willReturn(null);
        $this->environment->method('managedDirExists')->willReturn(true);
        $this->environment->method('managedPackageDir')->willReturn('/wp-content/plugins/woocommerce');

        $this->expectException(\Loopress\Dependencies\Exception\UnmanagedPackageException::class);
        $this->service->sync(['plugins' => ['woocommerce' => '9.4.2']], null, false);
    }

    public function test_sync_stages_unmanaged_folder_when_forced_and_discards_it_on_success(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('readComposerLock')->willReturn(null);
        $this->environment->method('managedDirExists')->willReturn(true);
        $this->environment->method('readComposerJsonRaw')->willReturn('{}');
        $this->environment->method('stageManagedDir')->with('wpackagist-plugin/woocommerce')->willReturn('/staging/woocommerce-abc');

        $this->environment->expects($this->never())->method('restoreStagedDir');
        $this->environment->expects($this->once())->method('discardStagedDir')->with('/staging/woocommerce-abc');
        $this->runner->method('run')->willReturn(['exit_code' => 0, 'output' => 'ok']);

        $this->service->sync(['plugins' => ['woocommerce' => '9.4.2']], null, true);
    }

    public function test_sync_restores_a_staged_folder_when_the_manifest_cannot_be_written(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('readComposerLock')->willReturn(null);
        $this->environment->method('managedDirExists')->willReturn(true);
        $this->environment->method('stageManagedDir')->willReturn('/staging/woocommerce-abc');
        $this->environment->method('writeComposerJson')->willThrowException(new \Loopress\Dependencies\Exception\ComposerException('read-only'));

        $this->environment->expects($this->once())->method('restoreStagedDir')->with('wpackagist-plugin/woocommerce', '/staging/woocommerce-abc');
        $this->runner->expects($this->never())->method('run');

        $this->expectException(\Loopress\Dependencies\Exception\ComposerException::class);
        $this->service->sync(['plugins' => ['woocommerce' => '9.4.2']], null, true);
    }

    // Regression coverage: removeManagedDir() used to delete a force-takeover's original folder
    // outright, before Composer ever ran; a failed run then left the site with neither the old
    // files nor the new ones. The takeover now stages (moves) the folder instead, so a failure
    // can restore it, same as composer.json/composer.lock already do.
    public function test_sync_restores_a_staged_folder_when_the_forced_takeover_fails(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('readComposerLock')->willReturn(null);
        $this->environment->method('managedDirExists')->willReturn(true);
        $this->environment->method('stageManagedDir')->with('wpackagist-plugin/woocommerce')->willReturn('/staging/woocommerce-abc');

        $this->environment->expects($this->once())->method('restoreStagedDir')->with('wpackagist-plugin/woocommerce', '/staging/woocommerce-abc');
        $this->environment->expects($this->never())->method('discardStagedDir');
        $this->runner->method('run')->willReturn(['exit_code' => 1, 'output' => 'Install failed.']);

        try {
            $this->service->sync(['plugins' => ['woocommerce' => '9.4.2']], null, true);
            $this->fail('Expected RuntimeException');
        } catch (\RuntimeException $e) {
            $this->assertSame('Install failed.', $e->getMessage());
        }
    }

    public function test_sync_restores_previous_manifests_on_failure(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('readComposerLock')->willReturn('{"old": "lock"}');
        $this->environment->method('managedDirExists')->willReturn(false);

        $writtenJson = [];
        $this->environment->method('writeComposerJson')
            ->willReturnCallback(function (array $json) use (&$writtenJson): void {
                $writtenJson[] = $json;
            });
        $writtenLock = [];
        $this->environment->method('writeComposerLock')
            ->willReturnCallback(function (string $lock) use (&$writtenLock): void {
                $writtenLock[] = $lock;
            });

        $this->runner->method('run')->willReturn(['exit_code' => 1, 'output' => 'Install failed.']);

        try {
            $this->service->sync(['plugins' => []], '{"new": "lock"}', false);
            $this->fail('Expected RuntimeException');
        } catch (\RuntimeException $e) {
            $this->assertSame('Install failed.', $e->getMessage());
        }

        $this->assertCount(2, $writtenJson); // rendered, then rollback
        // Only the rollback restore writes the lock: the client's '{"new": "lock"}' is never
        // written to disk at any point.
        $this->assertSame(['{"old": "lock"}'], $writtenLock);
    }

    public function test_sync_deletes_the_resolved_lock_on_failure_when_none_existed_before(): void
    {
        $this->stubScaffoldIdentity();
        $this->environment->method('readComposerJson')->willReturn(['require' => []]);
        $this->environment->method('readComposerLock')->willReturn(null);
        $this->environment->method('managedDirExists')->willReturn(false);

        // `composer update` on a lockless project writes a fresh composer.lock; a failed sync
        // drops it. The client lock is never written, so this is the only lock cleanup.
        $this->environment->expects($this->never())->method('writeComposerLock');
        $this->environment->expects($this->once())->method('deleteComposerLock');
        $this->runner->method('run')->willReturn(['exit_code' => 1, 'output' => 'Install failed.']);

        $this->expectException(\RuntimeException::class);
        $this->service->sync(['plugins' => []], '{"new": "lock"}', false);
    }
}
