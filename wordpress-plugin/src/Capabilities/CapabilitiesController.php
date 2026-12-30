<?php

declare(strict_types=1);

namespace Loopress\Capabilities;

use Loopress\Acf\AcfService;
use Loopress\Form\FormService;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use WP_REST_Response;

/**
 * What this site can do, read by the CLI once per command so it decides before running anything
 * instead of pushing and reading the error back (e.g. snippets on a site without a snippet plugin).
 * Shipped in both editions. Full-only features extend it through the `loopress_capabilities`
 * filter (the edition, the snippet plugin, the Loopress child theme), so this shared code never
 * references them, same as `loopress_admin_data`.
 * @psalm-api
 */
final readonly class CapabilitiesController
{
    use RequiresManageOptionsCapability;

    public function __construct(private AcfService $acf, private FormService $forms) {}

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/capabilities', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_capabilities'],
            'permission_callback' => $this->permissionCallback(),
        ]);
    }

    public function get_capabilities(): WP_REST_Response
    {
        /** @var array<string, mixed> $capabilities */
        $capabilities = apply_filters('loopress_capabilities', [
            'version'         => LOOPRESS_VERSION,
            'edition'         => 'light',
            // The features both editions ship, Full adds its own (loopress.php). The CLI skips or
            // refuses a step whose module is missing instead of hitting its 404.
            'modules'         => ['acf', 'content', 'form', 'menu', 'options', 'post-types', 'themes'],
            'environmentType' => wp_get_environment_type(),
            // On a network, the routes that write code or switch themes need a super admin (see
            // RequiresCodeCapability), so the CLI can explain their 403.
            'multisite'       => is_multisite(),
            // The stack the site runs on, so the CLI can record it (`runtime` in loopress.json).
            'runtime'         => ['wordpress' => get_bloginfo('version'), 'php' => PHP_VERSION],
            // `acfVersion`: the ACF loaded on the site, null when none is. With `acf` false, an
            // ACF too old for Loopress (before 6.1), so the CLI can say which version is needed.
            'integrations'    => ['acf' => $this->acf->isActive(), 'acfVersion' => $this->acf->version(), 'form' => $this->forms->isActive()],
            // `parentMissing`: a child theme whose parent folder is gone, a blank page with a 200.
            'theme'           => [
                'active'        => get_stylesheet(),
                'template'      => get_template(),
                'isBlock'       => wp_is_block_theme(),
                'parentMissing' => get_stylesheet() !== get_template() && !is_dir(get_template_directory()),
            ],
        ]);

        // `resources` is the same list as `modules`, under the name the CLI reads. `modules` stays
        // until a later release drops it.
        $capabilities['resources'] = $capabilities['modules'] ?? [];

        return new WP_REST_Response($capabilities, 200);
    }
}
