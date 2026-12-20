<?php

declare(strict_types=1);

namespace Loopress\AdminPage;

use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use WP_REST_Response;

/**
 * The total behind the badge in the admin bar and the menu. Each feature adds its own entries to
 * the `loopress_notifications` filter, so this class never references a feature (a Light build
 * has none of the Full ones): `[{id, status, label}]`, status being info, warning or error.
 *
 * @psalm-api
 */
final class NotificationsController
{
    use RequiresManageOptionsCapability;

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/notifications', [
            'methods'             => 'GET',
            'callback'            => [$this, 'get_notifications'],
            'permission_callback' => $this->permissionCallback(),
        ]);
    }

    public function get_notifications(): WP_REST_Response
    {
        /** @var mixed $items */
        $items = apply_filters('loopress_notifications', []);
        $items = is_array($items) ? array_values($items) : [];

        return new WP_REST_Response(['count' => count($items), 'items' => $items], 200);
    }
}
