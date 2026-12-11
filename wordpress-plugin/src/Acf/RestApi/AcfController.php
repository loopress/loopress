<?php

declare(strict_types=1);

namespace Loopress\Acf\RestApi;

use Loopress\Acf\Service\AcfService;
use Loopress\Infrastructure\InvalidRequestException;
use Loopress\Infrastructure\Narrow;
use Loopress\Infrastructure\NotFoundException;
use Loopress\Infrastructure\Revision;
use Loopress\RestApi\MapsServiceExceptions;
use Loopress\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

// phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).

/** @psalm-api */
final class AcfController
{
    use MapsServiceExceptions;
    use RequiresManageOptionsCapability;

    private const ACF_INACTIVE = 'ACF is not active';

    private const NAMESPACE = 'loopress/v1';

    /** URL-friendly slug (used in the route) => ACF's own internal post type constant. */
    private const TYPE_SLUGS = [
        'field-groups'  => 'acf-field-group',
        'options-pages' => 'acf-ui-options-page',
        'post-types'    => 'acf-post-type',
        'taxonomies'    => 'acf-taxonomy',
    ];

    public function __construct(private AcfService $acfService) {}

    public function register_routes(): void
    {
        register_rest_route(self::NAMESPACE, '/acf/(?P<type>field-groups|post-types|taxonomies|options-pages)', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list_objects'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => $this->typeArg(),
            ],
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'upsert_object'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => $this->typeArg(),
            ],
        ]);

        // Read-only despite the POST: the objects travel in the body, a GET has none.
        register_rest_route(self::NAMESPACE, '/acf/normalize/(?P<type>field-groups|post-types|taxonomies|options-pages)', [
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'normalize_objects'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => $this->typeArg(),
            ],
        ]);

        register_rest_route(self::NAMESPACE, '/acf/(?P<type>field-groups|post-types|taxonomies|options-pages)/(?P<key>[A-Za-z0-9_-]+)', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_object'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => array_merge($this->typeArg(), $this->keyArg()),
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'delete_object'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => array_merge($this->typeArg(), $this->keyArg()),
            ],
        ]);
    }

    public function list_objects(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(fn(): WP_REST_Response => new WP_REST_Response($this->acfService->list($this->postType($request)), 200));
    }

    public function get_object(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(fn(): WP_REST_Response => new WP_REST_Response(
            $this->acfService->get($this->postType($request), Narrow::string($request->get_param('key')))
                ?? throw new NotFoundException('ACF object not found'),
            200,
        ));
    }

    public function upsert_object(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(function () use ($request): WP_REST_Response {
            $data = $request->get_json_params();
            if ($data === []) {
                throw new InvalidRequestException('Request body must be a non-empty JSON object.');
            }

            // Protocol metadata sent next to the ACF object, never forwarded to upsert(): it must
            // not leak into what acf_import_internal_post_type() persists.
            $expectedRevision = Revision::expected($data['expectedRevision'] ?? null);
            unset($data['expectedRevision']);

            // A JSON object's members: a numeric key (decoded as an int) is never one of them.
            return new WP_REST_Response($this->acfService->upsert($this->postType($request), Narrow::map($data), $expectedRevision), 200);
        });
    }

    public function normalize_objects(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(function () use ($request): WP_REST_Response {
            $objects = $request->get_json_params()['objects'] ?? null;
            // Not array_is_list(): Plugin Check reads it as WP 6.5+, Light supports 6.2.
            if (!is_array($objects) || array_values($objects) !== $objects || array_filter($objects, 'is_array') !== $objects) {
                throw new InvalidRequestException('Request body must be {"objects": [...]}, a list of ACF objects.');
            }
            /** @var list<array<mixed>> $objects proven just above, Psalm doesn't narrow that check */

            return new WP_REST_Response($this->acfService->normalize($this->postType($request), array_map(Narrow::map(...), $objects)), 200);
        });
    }

    public function delete_object(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(function () use ($request): WP_REST_Response {
            if (!$this->acfService->delete($this->postType($request), Narrow::string($request->get_param('key')))) {
                throw new NotFoundException('ACF object not found');
            }

            return new WP_REST_Response(null, 204);
        });
    }

    /** @param callable(): WP_REST_Response $handler */
    private function whenActive(callable $handler): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($handler): WP_REST_Response {
            if (!$this->acfService->isActive()) {
                throw new InvalidRequestException(self::ACF_INACTIVE);
            }

            return $handler();
        });
    }

    private function postType(WP_REST_Request $request): string
    {
        return self::TYPE_SLUGS[Narrow::string($request->get_param('type'))];
    }

    /** @return array<string, mixed> */
    private function typeArg(): array
    {
        return [
            'type' => [
                'required' => true,
                'type'     => 'string',
                'enum'     => array_keys(self::TYPE_SLUGS),
            ],
        ];
    }

    /** @return array<string, mixed> */
    private function keyArg(): array
    {
        return [
            'key' => [
                'required'          => true,
                'type'              => 'string',
                'validate_callback' => fn(mixed $v): bool => is_string($v) && $v !== '',
            ],
        ];
    }
}
