<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Api\RestApi;

use Loopress\Tests\Stubs\RestRequest;
use Brain\Monkey;
use Brain\Monkey\Functions;
use Loopress\Api\ApiNamespace;
use Loopress\Api\RestApi\ApiNamespaceController;
use PHPUnit\Framework\TestCase;

class ApiNamespaceControllerTest extends TestCase
{
    private ApiNamespaceController $controller;

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
        $this->controller = new ApiNamespaceController();
    }

    protected function tearDown(): void
    {
        Monkey\tearDown();
        parent::tearDown();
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
        $this->assertSame(['error' => '"wc/v3" is already registered on this site by WordPress or another plugin: routes there would replace its endpoints. Pick another api.namespace.'], $response->get_data());
    }

    public function test_update_namespace_accepts_the_one_loopress_registered_on_an_earlier_push(): void
    {
        $this->registeredNamespaces(['wp/v2', 'my-api/v1'], 'my-api/v1');
        Functions\expect('update_option')->once()->with(ApiNamespace::OPTION, 'my-api/v1')->andReturn(true);

        $response = $this->controller->update_namespace(RestRequest::with(['namespace' => 'my-api/v1']));

        $this->assertSame(200, $response->status);
    }

    /** @param list<string> $namespaces */
    private function registeredNamespaces(array $namespaces, string $current = ApiNamespace::DEFAULT): void
    {
        Functions\when('get_option')->justReturn($current);
        Functions\when('rest_get_server')->justReturn(new class($namespaces) {
            /** @param list<string> $namespaces */
            public function __construct(private readonly array $namespaces) {}

            /** @return list<string> */
            public function get_namespaces(): array
            {
                return $this->namespaces;
            }
        });
    }
}
