<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Capabilities;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use Loopress\Acf\AcfService;
use Loopress\Capabilities\CapabilitiesController;
use Loopress\Form\FormService;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

class CapabilitiesControllerTest extends BrainMonkeyTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('get_bloginfo')->justReturn('6.8.3');
        Functions\when('wp_get_environment_type')->justReturn('local');
        Functions\when('get_stylesheet')->justReturn('twentytwentyfive');
        Functions\when('get_template')->justReturn('twentytwentyfive');
        Functions\when('wp_is_block_theme')->justReturn(true);
        Functions\when('is_multisite')->justReturn(false);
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
            'theme'           => ['active' => 'twentytwentyfive', 'template' => 'twentytwentyfive', 'isBlock' => true, 'parentMissing' => false],
            'resources'       => ['acf', 'content', 'form', 'menu', 'options', 'post-types', 'themes'],
        ], $response->get_data());
    }

    public function test_reports_a_child_theme_whose_parent_is_not_on_the_server(): void
    {
        Functions\when('get_stylesheet')->justReturn('acme-child');
        $parentMissing = function (string $directory): mixed {
            Functions\when('get_template_directory')->justReturn($directory);
            $data = $this->controller(false, false)->get_capabilities()->get_data();
            $this->assertIsArray($data);
            $this->assertIsArray($data['theme']);

            return $data['theme']['parentMissing'];
        };

        $this->assertTrue($parentMissing(__DIR__ . '/missing-theme'));
        $this->assertFalse($parentMissing(__DIR__));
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
