<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Capabilities;

use Brain\Monkey;
use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use Loopress\Acf\Service\AcfService;
use Loopress\Capabilities\RestApi\CapabilitiesController;
use Loopress\Form\Service\FormService;
use PHPUnit\Framework\TestCase;

class CapabilitiesControllerTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
        Functions\when('get_bloginfo')->justReturn('6.8.3');
        Functions\when('wp_get_environment_type')->justReturn('local');
        Functions\when('get_stylesheet')->justReturn('twentytwentyfive');
        Functions\when('get_template')->justReturn('twentytwentyfive');
        Functions\when('wp_is_block_theme')->justReturn(true);
        Functions\when('is_multisite')->justReturn(false);
    }

    protected function tearDown(): void
    {
        Monkey\tearDown();
        parent::tearDown();
    }

    private function controller(bool $acf, bool $form, ?string $acfVersion = null): CapabilitiesController
    {
        $acfService = $this->createStub(AcfService::class);
        $acfService->method('isActive')->willReturn($acf);
        $acfService->method('version')->willReturn($acfVersion);
        $formService = $this->createStub(FormService::class);
        $formService->method('isActive')->willReturn($form);

        return new CapabilitiesController($acfService, $formService);
    }

    public function test_reports_the_light_edition_its_integrations_and_the_active_theme(): void
    {
        $response = $this->controller(true, false, '6.4.2')->get_capabilities();

        $this->assertSame(200, $response->status);
        $this->assertSame([
            'version'         => LOOPRESS_VERSION,
            'edition'         => 'light',
            'modules'         => ['acf', 'content', 'form', 'menu', 'options', 'post-types', 'themes'],
            'environmentType' => 'local',
            'multisite'       => false,
            'runtime'         => ['wordpress' => '6.8.3', 'php' => PHP_VERSION],
            'integrations'    => ['acf' => true, 'acfVersion' => '6.4.2', 'form' => false],
            'theme'           => ['active' => 'twentytwentyfive', 'template' => 'twentytwentyfive', 'isBlock' => true],
            'resources'       => ['acf', 'content', 'form', 'menu', 'options', 'post-types', 'themes'],
        ], $response->get_data());
    }

    public function test_an_acf_too_old_is_inactive_with_its_version(): void
    {
        $data = $this->controller(false, false, '6.0.7')->get_capabilities()->get_data();

        $this->assertIsArray($data);
        $this->assertSame(['acf' => false, 'acfVersion' => '6.0.7', 'form' => false], $data['integrations']);
    }

    public function test_no_acf_has_no_version(): void
    {
        $data = $this->controller(false, false)->get_capabilities()->get_data();

        $this->assertIsArray($data);
        $this->assertSame(['acf' => false, 'acfVersion' => null, 'form' => false], $data['integrations']);
    }

    public function test_full_only_features_extend_it_through_the_filter(): void
    {
        Filters\expectApplied('loopress_capabilities')->once()->andReturnUsing(
            static fn(array $capabilities): array => array_merge($capabilities, ['edition' => 'full'])
        );

        $data = $this->controller(false, false)->get_capabilities()->get_data();

        $this->assertIsArray($data);
        $this->assertSame('full', $data['edition']);
    }
}
