<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Dependencies;

use Brain\Monkey\Functions;
use Loopress\Dependencies\ComposerController;
use Loopress\Dependencies\Exception\ConcurrentOperationException;
use Loopress\Dependencies\Exception\UnmanagedPackageException;
use Loopress\Dependencies\Service\ComposerService;
use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\MockObject\MockObject;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class ComposerControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private ComposerService&MockObject $composerService;
    private ComposerController $controller;

    protected function setUp(): void
    {
        parent::setUp();

        Functions\when('is_multisite')->justReturn(false);
        $this->composerService = $this->createMock(ComposerService::class);
        $this->controller    = new ComposerController($this->composerService);
    }

    private function invokePrivate(string $method, mixed ...$args): mixed
    {
        $ref = new \ReflectionMethod(ComposerController::class, $method);
        return $ref->invoke($this->controller, ...$args);
    }

    // ── arg validation ───────────────────────────────────────────────────────

    public function test_package_arg_is_required(): void
    {
        $arg = $this->invokePrivate('packageArg', true);
        $this->assertTrue(self::at($arg, 'required'));
    }

    public function test_package_arg_rejects_invalid_names(): void
    {
        $validate = self::at($this->invokePrivate('packageArg', true), 'validate_callback');
        $this->assertIsCallable($validate);
        $this->assertFalse($validate(''));
        $this->assertFalse($validate('../../../etc/passwd'));
        $this->assertFalse($validate('no-slash'));
        $this->assertTrue($validate('vendor/package'));
        $this->assertTrue($validate('guzzlehttp/guzzle'));
        $this->assertTrue($validate('Vendor/Package'), 'Composer reads names in any case');
        $this->assertFalse($validate('vendor/package --with-dependencies'));
    }

    public function test_version_arg_rejects_invalid_constraints(): void
    {
        $validate = self::at($this->invokePrivate('versionArg', false), 'validate_callback');
        $this->assertIsCallable($validate);
        $this->assertFalse($validate('; rm -rf /'));
        $this->assertFalse($validate('$(evil)'));
        $this->assertFalse($validate(['^1.0']));
        $this->assertTrue($validate('^1.0'));
        $this->assertTrue($validate('*'));
        $this->assertTrue($validate('1.2.3'));
    }

    public function test_version_arg_accepts_common_composer_constraints(): void
    {
        $validate = self::at($this->invokePrivate('versionArg', false), 'validate_callback');
        $this->assertIsCallable($validate);
        $this->assertTrue($validate('>=8.0'));
        $this->assertTrue($validate('~1.2'));
        $this->assertTrue($validate('^1.0 || ^2.0'));
        $this->assertTrue($validate('>=1.0, <2.0'));
        $this->assertTrue($validate('dev-main'));
        $this->assertTrue($validate('1.0.0-beta1@dev'));
    }

    // ── lock arg (advisory, size-capped) ─────────────────────────────────────

    public function test_lock_arg_accepts_null_and_a_normal_sized_lock(): void
    {
        $this->assertTrue(ComposerController::validateLockArg(null));
        $this->assertTrue(ComposerController::validateLockArg('{"packages":[]}'));
        $this->assertTrue(ComposerController::validateLockArg(str_repeat('x', 5 * 1024 * 1024)));
    }

    public function test_lock_arg_rejects_an_oversized_lock_and_non_strings(): void
    {
        $this->assertFalse(ComposerController::validateLockArg(str_repeat('x', 5 * 1024 * 1024 + 1)));
        $this->assertFalse(ComposerController::validateLockArg(123));
        $this->assertFalse(ComposerController::validateLockArg(['packages' => []]));
    }

    // ── DISALLOW_FILE_MODS ───────────────────────────────────────────────────

    /** @return array<string, callable(): mixed> route => permission_callback */
    private function permissionCallbacks(): array
    {
        $callbacks = [];
        Functions\when('register_rest_route')->alias(
            static function (string $routeNamespace, string $route, array $args) use (&$callbacks): void {
                $callback = $args['permission_callback'] ?? null;
                self::assertIsCallable($callback);
                $callbacks[$route] = $callback;
            },
        );
        $this->controller->register_routes();

        return $callbacks;
    }

    public function test_file_writing_routes_are_refused_when_file_mods_are_disallowed(): void
    {
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('wp_is_file_mod_allowed')->justReturn(false);
        $callbacks = $this->permissionCallbacks();

        foreach (['/composer/require', '/composer/remove', '/composer/repair', '/composer/sync'] as $route) {
            $refusal = $callbacks[$route]();
            $this->assertInstanceOf(\WP_Error::class, $refusal, $route);
            $this->assertSame(['status' => 403], $refusal->get_error_data());
        }
        // Read-only routes stay available, so the admin still sees what is installed.
        $this->assertTrue($callbacks['/composer/installed']());
    }

    public function test_file_writing_routes_are_allowed_when_file_mods_are_allowed(): void
    {
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_get_environment_type')->justReturn('local');

        $callbacks = $this->permissionCallbacks();
        foreach (['/composer/require', '/composer/remove', '/composer/repair'] as $route) {
            $this->assertTrue($callbacks[$route](), $route);
        }
    }

    /** @return array<string, array{string}> */
    public static function nonLocalEnvironments(): array
    {
        return ['production' => ['production'], 'staging' => ['staging'], 'unset defaults to production' => ['production']];
    }

    #[DataProvider('nonLocalEnvironments')]
    public function test_require_remove_repair_are_refused_outside_local_environments(string $type): void
    {
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_get_environment_type')->justReturn($type);
        $callbacks = $this->permissionCallbacks();

        foreach (['/composer/require', '/composer/remove', '/composer/repair'] as $route) {
            $result = $callbacks[$route]();
            $this->assertInstanceOf(\WP_Error::class, $result, $route);
            $this->assertSame('loopress_composer_local_only', $result->get_error_code());
            $this->assertSame(['status' => 403], $result->get_error_data());
            $this->assertStringContainsString('lps composer push', $result->get_error_message());
        }
        // Reading and `lps composer push` (sync) keep working everywhere.
        $this->assertTrue($callbacks['/composer/installed']());
        $this->assertTrue($callbacks['/composer/sync']());
    }

    public function test_development_environment_may_change_dependencies(): void
    {
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_get_environment_type')->justReturn('development');

        $this->assertTrue($this->permissionCallbacks()['/composer/require']());
        $this->assertTrue(ComposerController::composerWritable());
    }

    public function test_file_writing_routes_still_require_manage_options(): void
    {
        Functions\when('current_user_can')->justReturn(false);
        Functions\when('wp_is_file_mod_allowed')->justReturn(true);
        Functions\when('wp_get_environment_type')->justReturn('local');

        $this->assertFalse($this->permissionCallbacks()['/composer/require']());
    }

    // ── get_versions ─────────────────────────────────────────────────────────

    public function test_get_versions_returns_404_when_package_not_found(): void
    {
        $this->composerService->method('getVersions')->willReturn(null);
        $request  = RestRequest::with(['package' => 'vendor/package']);
        $response = $this->controller->get_versions($request);
        $this->assertSame(404, $response->status);
    }

    public function test_get_versions_returns_versions_list(): void
    {
        $versions = [['version' => '1.0.0', 'php_compatible' => true, 'php_constraint' => '>=8.0']];
        $this->composerService->method('getVersions')->willReturn($versions);
        $request  = RestRequest::with(['package' => 'vendor/package']);
        $response = $this->controller->get_versions($request);
        $this->assertSame(200, $response->status);
        $this->assertSame($versions, $response->data);
    }

    public function test_get_versions_returns_500_on_runtime_exception(): void
    {
        $this->composerService->method('getVersions')
            ->willThrowException(new \RuntimeException('Network error'));
        $request  = RestRequest::with(['package' => 'vendor/package']);
        $response = $this->controller->get_versions($request);
        $this->assertSame(500, $response->status);
    }

    // ── require_package ───────────────────────────────────────────────────────

    public function test_require_package_returns_200_on_success(): void
    {
        $this->composerService->method('requirePackage')->willReturn('Output text');
        $request  = RestRequest::with(['package' => 'vendor/pkg', 'version' => '^1.0']);
        $response = $this->controller->require_package($request);
        $this->assertSame(200, $response->status);
        $this->assertArrayHasKey('message', self::arrayAt($response->data));
        $this->assertArrayHasKey('output', self::arrayAt($response->data));
    }

    public function test_require_package_returns_500_on_failure(): void
    {
        $this->composerService->method('requirePackage')
            ->willThrowException(new \RuntimeException('Install failed.'));
        $request  = RestRequest::with(['package' => 'vendor/pkg', 'version' => '^1.0']);
        $response = $this->controller->require_package($request);
        $this->assertSame(500, $response->status);
    }

    public function test_require_package_returns_409_when_another_operation_is_running(): void
    {
        $this->composerService->method('requirePackage')
            ->willThrowException(new ConcurrentOperationException('Another Composer operation is already running.'));
        $request  = RestRequest::with(['package' => 'vendor/pkg', 'version' => '^1.0']);
        $response = $this->controller->require_package($request);
        $this->assertSame(409, $response->status);
    }

    public function test_sync_returns_409_when_another_operation_is_running(): void
    {
        $this->composerService->method('sync')
            ->willThrowException(new ConcurrentOperationException('Another Composer operation is already running.'));
        $request  = RestRequest::with(['intent' => ['plugins' => []]]);
        $response = $this->controller->sync($request);
        $this->assertSame(409, $response->status);
    }

    public function test_sync_returns_400_when_intent_is_not_an_object(): void
    {
        $response = $this->controller->sync(RestRequest::with(['intent' => 'nope']));
        $this->assertSame(400, $response->status);
    }

    public function test_sync_returns_400_when_plugins_section_is_a_scalar(): void
    {
        $this->composerService->expects($this->never())->method('sync');
        $response = $this->controller->sync(RestRequest::with(['intent' => ['plugins' => 'woocommerce']]));
        $this->assertSame(400, $response->status);
    }

    public function test_sync_returns_400_when_themes_section_is_a_list(): void
    {
        $this->composerService->expects($this->never())->method('sync');
        $response = $this->controller->sync(RestRequest::with(['intent' => ['themes' => ['generatepress']]]));
        $this->assertSame(400, $response->status);
    }

    public function test_sync_returns_400_when_a_library_version_is_not_a_string(): void
    {
        $this->composerService->expects($this->never())->method('sync');
        $response = $this->controller->sync(RestRequest::with(['intent' => ['libraries' => ['monolog/monolog' => 3]]]));
        $this->assertSame(400, $response->status);
    }

    public function test_sync_returns_422_on_unmanaged_package_collision(): void
    {
        $collisions = [['slug' => 'woocommerce', 'type' => 'plugin', 'path' => '/x', 'installedVersion' => '']];
        $this->composerService->method('sync')
            ->willThrowException(new UnmanagedPackageException($collisions));
        $response = $this->controller->sync(RestRequest::with(['intent' => ['plugins' => ['woocommerce' => '9.4.2']]]));
        $this->assertSame(422, $response->status);
        $this->assertSame('unmanaged_plugins_present', self::at($response->data, 'error'));
        $this->assertSame($collisions, self::at($response->data, 'collisions'));
    }

    public function test_sync_returns_200_with_service_result(): void
    {
        $result = ['message' => 'ok', 'output' => '...', 'composerJson' => '{}', 'composerLock' => null, 'removed' => []];
        $this->composerService->method('sync')->willReturn($result);
        $response = $this->controller->sync(RestRequest::with(['intent' => ['plugins' => []]]));
        $this->assertSame(200, $response->status);
        $this->assertSame($result, $response->data);
    }

    // ── get_json ─────────────────────────────────────────────────────────────

    public function test_get_json_returns_404_when_missing(): void
    {
        $this->composerService->method('getJson')->willReturn(null);
        $response = $this->controller->get_json();
        $this->assertSame(404, $response->status);
    }

    public function test_get_json_returns_200_with_composer_json(): void
    {
        $this->composerService->method('getJson')->willReturn('{"name":"demo/site"}');
        $response = $this->controller->get_json();
        $this->assertSame(200, $response->status);
        $this->assertSame('{"name":"demo/site"}', self::at($response->data, 'composerJson'));
    }

    // ── remove_package ────────────────────────────────────────────────────────

    public function test_remove_package_returns_200_on_success(): void
    {
        $this->composerService->method('removePackage')->willReturn('Removed.');
        $request  = RestRequest::with(['package' => 'vendor/pkg']);
        $response = $this->controller->remove_package($request);
        $this->assertSame(200, $response->status);
    }

    // ── repair ────────────────────────────────────────────────────────────────

    public function test_repair_returns_200_on_success(): void
    {
        $this->composerService->method('repair')->willReturn('Done.');
        $response = $this->controller->repair();
        $this->assertSame(200, $response->status);
    }

    // ── get_diagnostics ───────────────────────────────────────────────────────

    public function test_get_diagnostics_returns_200_with_data(): void
    {
        $data = ['php_version' => '8.2.0', 'platform_php' => '8.2.0', 'issues' => []];
        $this->composerService->method('getDiagnostics')->willReturn($data);
        $response = $this->controller->get_diagnostics();
        $this->assertSame(200, $response->status);
        $this->assertSame($data, $response->data);
    }

    // ── get_outdated ──────────────────────────────────────────────────────────

    public function test_get_outdated_returns_200_with_data(): void
    {
        $data = [['name' => 'vendor/pkg', 'version' => '1.0.0', 'latest' => '1.1.0']];
        $this->composerService->method('getOutdated')->willReturn($data);
        $response = $this->controller->get_outdated();
        $this->assertSame(200, $response->status);
        $this->assertSame($data, $response->data);
    }

    public function test_get_outdated_returns_500_on_failure(): void
    {
        $this->composerService->method('getOutdated')
            ->willThrowException(new \RuntimeException('Outdated check failed.'));
        $response = $this->controller->get_outdated();
        $this->assertSame(500, $response->status);
    }

    public function test_get_outdated_returns_409_when_another_operation_is_running(): void
    {
        $this->composerService->method('getOutdated')
            ->willThrowException(new ConcurrentOperationException('Another Composer operation is already running.'));
        $response = $this->controller->get_outdated();
        $this->assertSame(409, $response->status);
    }

    // ── get_audit ─────────────────────────────────────────────────────────────

    public function test_get_audit_returns_200_on_success(): void
    {
        $data = ['advisories' => [], 'abandoned' => []];
        $this->composerService->method('audit')->willReturn($data);
        $response = $this->controller->get_audit();
        $this->assertSame(200, $response->status);
    }

    public function test_get_audit_returns_500_on_failure(): void
    {
        $this->composerService->method('audit')
            ->willThrowException(new \RuntimeException('Audit failed.'));
        $response = $this->controller->get_audit();
        $this->assertSame(500, $response->status);
    }

    // ── what the CLI and wp-admin print ──────────────────────────────────────

    /** @return array<string, array{string, string, \RuntimeException, int, array<string, string>}> controller method, service method, failure, status, body */
    public static function refusals(): array
    {
        $busy   = new ConcurrentOperationException('Another Composer operation is already running.');
        $failed = new \RuntimeException('Your requirements could not be resolved.');
        $isBusy = ['error' => 'Another Composer operation is already running.'];
        $output = ['output' => 'Your requirements could not be resolved.'];

        return [
            'require while busy'  => ['require_package', 'requirePackage', $busy, 409, $isBusy],
            'require that failed' => ['require_package', 'requirePackage', $failed, 500, ['error' => 'Failed to install vendor/pkg:^1.0.'] + $output],
            'remove while busy'   => ['remove_package', 'removePackage', $busy, 409, $isBusy],
            'remove that failed'  => ['remove_package', 'removePackage', $failed, 500, ['error' => 'Failed to remove vendor/pkg.'] + $output],
            'repair while busy'   => ['repair', 'repair', $busy, 409, $isBusy],
            'repair that failed'  => ['repair', 'repair', $failed, 500, ['error' => 'Repair failed.'] + $output],
            'push while busy'     => ['sync', 'sync', $busy, 409, $isBusy],
            'push that failed'    => ['sync', 'sync', $failed, 500, ['error' => 'Composer push failed.'] + $output],
            'audit while busy'    => ['get_audit', 'audit', $busy, 409, $isBusy],
        ];
    }

    /** @param array<string, string> $body */
    #[DataProvider('refusals')]
    public function test_a_failure_answers_its_status_and_its_reason(string $method, string $service, \RuntimeException $failure, int $status, array $body): void
    {
        $this->composerService->method($service)->willThrowException($failure);

        $response = $this->answer($method);

        $this->assertSame($status, $response->status);
        $this->assertSame($body, $response->data);
    }

    /** @return array<string, array{string, string, string}> controller method, service method, message */
    public static function changes(): array
    {
        return [
            'require' => ['require_package', 'requirePackage', 'vendor/pkg:^1.0 installed successfully.'],
            'remove'  => ['remove_package', 'removePackage', 'vendor/pkg removed successfully.'],
            'repair'  => ['repair', 'repair', 'Dependencies repaired successfully.'],
        ];
    }

    #[DataProvider('changes')]
    public function test_a_change_answers_what_was_done_and_composers_output(string $method, string $service, string $message): void
    {
        $this->composerService->method($service)->willReturn('Generating autoload files');

        $response = $this->answer($method);

        $this->assertSame(200, $response->status);
        $this->assertSame(['message' => $message, 'output' => 'Generating autoload files'], $response->data);
    }

    private function answer(string $method): \WP_REST_Response
    {
        $request = RestRequest::with(['package' => 'vendor/pkg', 'version' => '^1.0', 'intent' => ['plugins' => []]]);

        return match ($method) {
            'require_package' => $this->controller->require_package($request),
            'remove_package'  => $this->controller->remove_package($request),
            'repair'          => $this->controller->repair(),
            'sync'            => $this->controller->sync($request),
            'get_audit'       => $this->controller->get_audit(),
            default           => throw new \LogicException($method),
        };
    }

    public function test_sync_passes_the_known_sections_the_lock_and_the_force_flag(): void
    {
        $this->composerService->expects($this->once())->method('sync')
            ->with(['libraries' => ['monolog/monolog' => '^3.0'], 'themes' => ['generatepress' => '3.5.1']], '{"packages":[]}', true)
            ->willReturn(['message' => 'ok', 'output' => '', 'composerJson' => '{}', 'composerLock' => null, 'removed' => [], 'lockDrift' => []]);

        $response = $this->controller->sync(RestRequest::with([
            'intent' => ['themes' => ['generatepress' => '3.5.1'], 'libraries' => ['monolog/monolog' => '^3.0'], 'unknown' => ['a' => 'b']],
            'lock'   => '{"packages":[]}',
            'force'  => true,
        ]));

        $this->assertSame(200, $response->status);
    }

    public function test_sync_says_which_part_of_the_intent_is_wrong(): void
    {
        $this->composerService->expects($this->never())->method('sync');

        $this->assertSame(
            ['error' => 'Invalid intent: expected an object.'],
            $this->controller->sync(RestRequest::with(['intent' => 'nope']))->data,
        );
        $this->assertSame(
            ['error' => 'Invalid intent.themes: expected an object of slug => version.'],
            $this->controller->sync(RestRequest::with(['intent' => ['themes' => 'generatepress']]))->data,
        );
    }

    /** @return array<string, array{bool, string, bool}> file changes allowed, environment, writable */
    public static function sites(): array
    {
        return [
            'local'                      => [true, 'local', true],
            'production'                 => [true, 'production', false],
            'local, files are read-only' => [false, 'local', false],
        ];
    }

    #[DataProvider('sites')]
    public function test_wp_admin_offers_changes_only_where_the_routes_accept_them(bool $fileMods, string $type, bool $writable): void
    {
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('wp_is_file_mod_allowed')->justReturn($fileMods);
        Functions\when('wp_get_environment_type')->justReturn($type);

        $this->assertSame($writable, ComposerController::composerWritable());
        $this->assertSame($writable, $this->permissionCallbacks()['/composer/require']() === true);
    }
}
