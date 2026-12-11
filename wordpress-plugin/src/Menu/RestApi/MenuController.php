<?php

declare(strict_types=1);

namespace Loopress\Menu\RestApi;

use Loopress\Infrastructure\AmbiguousPostSlugException;
use Loopress\Infrastructure\InvalidRequestException;
use Loopress\Infrastructure\Narrow;
use Loopress\Infrastructure\NotFoundException;
use Loopress\Infrastructure\Revision;
use Loopress\Menu\Exception\MenuTargetNotFoundException;
use Loopress\Menu\Service\MenuService;
use Loopress\RestApi\MapsServiceExceptions;
use Loopress\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

/** @psalm-api */
final class MenuController
{
    use MapsServiceExceptions;
    use RequiresManageOptionsCapability;

    private const NAMESPACE = 'loopress/v1';

    private const STATUSES = [
        AmbiguousPostSlugException::class => 409,
        MenuTargetNotFoundException::class => 422,
    ];

    public function __construct(private MenuService $menuService) {}

    public function register_routes(): void
    {
        register_rest_route(self::NAMESPACE, '/menus', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list_menus'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'upsert_menu'],
                'permission_callback' => $this->permissionCallback(),
            ],
        ]);

        register_rest_route(self::NAMESPACE, '/menus/(?P<slug>[^/]+)', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_menu'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'delete_menu'],
                'permission_callback' => $this->permissionCallback(),
            ],
        ]);

        // A separate top-level route, not `/menus/locations`: the latter would be ambiguous
        // with the `{slug}` route above (a menu could genuinely be named "locations").
        register_rest_route(self::NAMESPACE, '/menu-locations', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_locations'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'update_locations'],
                'permission_callback' => $this->permissionCallback(),
            ],
        ]);
    }

    // ── menus ───────────────────────────────────────────────────────────────

    public function list_menus(): WP_REST_Response
    {
        return $this->mapServiceExceptions(
            fn(): WP_REST_Response => new WP_REST_Response($this->menuService->listMenus(), 200),
        );
    }

    public function get_menu(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(fn(): WP_REST_Response => new WP_REST_Response(
            $this->menuService->getMenu(Narrow::string($request->get_param('slug'))) ?? throw new NotFoundException('Menu not found'),
            200,
        ));
    }

    // POST alone covers create-or-update (the service resolves that server-side via the menu's
    // own `slug`), the same shape as ACF's push endpoint: no separate id, no rename-on-push.
    public function upsert_menu(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $body  = $request->get_json_params();
            $slug  = Narrow::string($body['slug'] ?? '');
            $name  = Narrow::string($body['name'] ?? '');
            $items = $body['items'] ?? [];

            if ($slug === '' || $name === '') {
                throw new InvalidRequestException('Request body must include a non-empty "slug" and "name".');
            }

            if (!is_array($items)) {
                throw new InvalidRequestException('Request body\'s "items" must be an array.');
            }

            $expectedRevision = Revision::expected($body['expectedRevision'] ?? null);

            return new WP_REST_Response($this->menuService->upsertMenu($slug, $name, array_values($items), $expectedRevision), 200);
        }, self::STATUSES);
    }

    public function delete_menu(WP_REST_Request $request): WP_REST_Response
    {
        $slug = Narrow::string($request->get_param('slug'));

        return $this->mapServiceExceptions(function () use ($slug): WP_REST_Response {
            if (!$this->menuService->deleteMenu($slug)) {
                throw new NotFoundException('Menu not found');
            }

            return new WP_REST_Response(['deleted' => true, 'slug' => $slug], 200);
        });
    }

    // ── locations ───────────────────────────────────────────────────────────

    public function get_locations(): WP_REST_Response
    {
        return $this->mapServiceExceptions(
            fn(): WP_REST_Response => new WP_REST_Response($this->asJsonObject($this->menuService->getLocations()), 200),
        );
    }

    public function update_locations(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            $body = $request->get_json_params();
            if (!is_array($body)) {
                throw new InvalidRequestException('Request body must be a JSON object of location => menu slug (or null).');
            }

            return new WP_REST_Response($this->asJsonObject($this->menuService->setLocations(Narrow::map($body))), 200);
        });
    }

    // A theme can register zero nav menu locations (or every location can end up unassigned in
    // $mapping), in which case the map below is a genuinely empty PHP array. json_encode()
    // can't tell that apart from an empty list, and would send `[]` instead of `{}`, which the
    // CLI's `location => slug` reader then rejects as "not a JSON object". Casting to an object
    // forces object encoding regardless of emptiness, the same ambiguity every PHP-to-JSON
    // association map has to guard against explicitly. Typed `object`, not `\stdClass`: that's
    // as precisely as a plain `(object)` array-cast is statically knowable, even though the
    // resulting instance always is one at runtime.
    /** @param array<string, null|string> $locations */
    private function asJsonObject(array $locations): object
    {
        return (object) $locations;
    }
}
