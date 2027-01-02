<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Api\RestApi;

use Loopress\Tests\Stubs\RestRequest;
use Brain\Monkey\Functions;
use Loopress\Api\ApiNamespace;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Api\RestApi\ApiNamespaceController;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\DataProvider;

class ApiNamespaceControllerTest extends BrainMonkeyTestCase
{
    private ApiNamespaceController $controller;

    protected function setUp(): void
    {
        parent::setUp();
        $this->controller = $this->controllerWithFiles([]);
    }

    public function test_get_namespace_reports_the_default_when_never_configured(): void
    {
        Functions\when('get_option')->justReturn(ApiNamespace::DEFAULT);

        $response = $this->controller->get_namespace();

        $this->assertSame(['namespace' => ApiNamespace::DEFAULT], $response->get_data());
        $this->assertSame(200, $response->status);
    }

    public function test_update_namespace_persists_and_echoes_the_new_value(): void
    {
        $this->registeredNamespaces(['wp/v2', 'loopress/v1']);
        Functions\expect('update_option')->once()->with(ApiNamespace::PREVIOUS_OPTION, ApiNamespace::DEFAULT, false)->andReturn(true);
        Functions\expect('update_option')->once()->with(ApiNamespace::OPTION, 'my-headless-api/v1')->andReturn(true);

        $request  = RestRequest::with(['namespace' => 'my-headless-api/v1']);
        $response = $this->controller->update_namespace($request);

        $this->assertSame(['namespace' => 'my-headless-api/v1'], $response->get_data());
        $this->assertSame(200, $response->status);
    }

    public function test_update_namespace_refuses_one_another_plugin_registered(): void
    {
        $this->registeredNamespaces(['wp/v2', 'wc/v3']);
        Functions\expect('update_option')->never();

        $response = $this->controller->update_namespace(RestRequest::with(['namespace' => 'wc/v3']));

        $this->assertSame(400, $response->status);
        $this->assertSame(['error' => '"wc/v3" is already registered on this site by WordPress or another plugin: routes there would replace its endpoints. Pick another route.namespace.'], $response->get_data());
    }

    public function test_update_namespace_accepts_the_one_loopress_registered_on_an_earlier_push(): void
    {
        $this->registeredNamespaces(['wp/v2', 'my-api/v1'], 'my-api/v1');
        Functions\expect('update_option')->once()->with(ApiNamespace::OPTION, 'my-api/v1')->andReturn(true);

        $response = $this->controller->update_namespace(RestRequest::with(['namespace' => 'my-api/v1']));

        $this->assertSame(200, $response->status);
    }

    // A route push that fails after moving the namespace puts the previous one back, which
    // RouteLoader no longer registers but another plugin may.
    public function test_update_namespace_restores_the_previous_one_even_when_another_plugin_registered_it(): void
    {
        $this->registeredNamespaces(['wp/v2', 'wc/v3'], 'acme/v1', 'wc/v3');
        Functions\expect('update_option')->once()->with(ApiNamespace::PREVIOUS_OPTION, 'acme/v1', false)->andReturn(true);
        Functions\expect('update_option')->once()->with(ApiNamespace::OPTION, 'wc/v3')->andReturn(true);

        $this->assertSame(200, $this->controller->update_namespace(RestRequest::with(['namespace' => 'wc/v3']))->status);
    }

    /** @return iterable<string, array{bool, int}> */
    public static function returnsToThePreviousNamespace(): iterable
    {
        yield 'failed push rollback' => [true, 200];
        yield 'deliberate change back' => [false, 400];
    }

    #[DataProvider('returnsToThePreviousNamespace')]
    public function test_only_a_rollback_skips_the_owner_check_of_versioned_route_files(bool $restore, int $status): void
    {
        $this->registeredNamespaces(['wp/v2', 'acme/v2', 'wc/v3'], 'vendor/v1', 'wc/v1');
        Functions\when('update_option')->justReturn(true);

        $request = RestRequest::with(['namespace' => 'wc/v1', 'restore' => $restore]);

        $this->assertSame($status, $this->controllerWithFiles(['search.v3'])->update_namespace($request)->status);
    }

    public function test_update_namespace_accepts_one_only_versioned_route_files_registered(): void
    {
        $this->registeredNamespaces(['wp/v2', 'acme/v1', 'acme/v2'], 'acme/v1');
        Functions\when('update_option')->justReturn(true);

        $this->assertSame(200, $this->controller->update_namespace(RestRequest::with(['namespace' => 'acme/v2']))->status);
    }

    /** @return iterable<string, array{list<string>, string, string}> */
    public static function filesThatDoNotFit(): iterable
    {
        yield 'two versions merged' => [['search', 'search.v2'], 'acme/v2', 'would resolve to the same route'];
        yield 'version owned by another plugin' => [['search.v3'], 'wc/v1', 'already registered on this site'];
        yield 'reserved version' => [['search.v1'], 'loopress/v2', "reserved for Loopress's own endpoints"];
    }

    /** @param list<string> $files */
    #[DataProvider('filesThatDoNotFit')]
    public function test_update_namespace_refuses_one_the_route_files_on_the_site_do_not_fit(array $files, string $wanted, string $reason): void
    {
        $this->registeredNamespaces(['wp/v2', 'wc/v3'], 'acme/v1');
        Functions\expect('update_option')->never();

        $response = $this->controllerWithFiles($files)->update_namespace(RestRequest::with(['namespace' => $wanted]));

        $this->assertSame(400, $response->status);
        $data = $response->get_data();
        $this->assertIsArray($data);
        $this->assertIsString($data['error']);
        $this->assertStringContainsString($reason, $data['error']);
    }

    public function test_update_namespace_ignores_the_route_files_the_same_push_prunes(): void
    {
        $this->registeredNamespaces(['wp/v2'], 'acme/v1');
        Functions\when('update_option')->justReturn(true);

        $request = RestRequest::with(['namespace' => 'acme/v2', 'prune' => ['search']]);

        $this->assertSame(200, $this->controllerWithFiles(['search', 'search.v2'])->update_namespace($request)->status);
    }

    /** @param list<string> $files */
    private function controllerWithFiles(array $files): ApiNamespaceController
    {
        $directory = $this->createStub(ApiDirectory::class);
        $directory->method('listSlugs')->willReturn($files);
        $directory->method('exclusively')->willReturnCallback(static fn(callable $work): mixed => $work());

        return new ApiNamespaceController($directory);
    }

    /** @param list<string> $namespaces */
    private function registeredNamespaces(array $namespaces, string $current = ApiNamespace::DEFAULT, string $previous = ''): void
    {
        Functions\when('get_option')->alias(static fn(string $name): string => $name === ApiNamespace::PREVIOUS_OPTION ? $previous : $current);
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
                // acme/v2 is what a '.v2' route file registers, any other namespace is someone else's.
                return ["/{$name}/search" => [$name === 'acme/v2' ? [ApiNamespace::ROUTE_MARKER => true] : []]];
            }
        });
    }
}
