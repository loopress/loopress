<?php

declare(strict_types=1);

namespace Loopress\Snippets\RestApi;

use Loopress\Infrastructure\Narrow;
use Loopress\Infrastructure\NotFoundException;
use Loopress\Infrastructure\Revision;
use Loopress\RestApi\MapsServiceExceptions;
use Loopress\RestApi\RequiresCodeCapability;
use Loopress\RestApi\RequiresManageOptionsCapability;
use Loopress\Snippets\Contract\SnippetData;
use Loopress\Snippets\Exception\NoActiveSnippetPluginException;
use Loopress\Snippets\Exception\SnippetProviderRequestException;
use Loopress\Snippets\Exception\UnsupportedLocationException;
use Loopress\Snippets\Service\SnippetService;
use WP_REST_Request;
use WP_REST_Response;

/** @psalm-api */
final class SnippetController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    private const NOT_FOUND = 'Snippet not found';

    /**
     * Canonical snippet locations, shared across every supported snippet plugin.
     * Each SnippetProvider translates these to/from its own backend's vocabulary.
     *
     * @var string[]
     */
    private const LOCATIONS = ['admin', 'body', 'everywhere', 'footer', 'frontend', 'header', 'once'];

    // Exception => HTTP status, passed to mapServiceExceptions (\RuntimeException => 500 is its
    // fallback). Reads surface an upstream provider failure as 502; writes add the 400 for an
    // unsupported location; delete only ever distinguishes "no active plugin".
    private const READ_STATUSES = [
        NoActiveSnippetPluginException::class  => 409,
        SnippetProviderRequestException::class => 502,
    ];
    private const WRITE_STATUSES = [
        UnsupportedLocationException::class    => 400,
        NoActiveSnippetPluginException::class  => 409,
        SnippetProviderRequestException::class => 502,
    ];
    private const DELETE_STATUSES = [NoActiveSnippetPluginException::class => 409];

    public function __construct(private SnippetService $snippetService) {}

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/snippets', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_snippets'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'create_snippet'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => [
                    'name'                 => ['required' => true,  'type' => 'string'],
                    'code'                 => ['required' => true,  'type' => 'string'],
                    'type'                 => ['required' => false, 'type' => 'string', 'default' => 'php', 'enum' => ['php', 'js', 'css', 'html', 'text']],
                    'active'               => ['required' => false, 'type' => 'boolean', 'default' => false],
                    'description'          => ['required' => false, 'type' => 'string',  'default' => ''],
                    'tags'                 => ['required' => false, 'type' => 'array',   'default' => [], 'items' => ['type' => 'string']],
                    'location'             => ['required' => false, 'type' => 'string', 'enum' => self::LOCATIONS],
                    'insertMethod'         => ['required' => false, 'type' => 'string', 'default' => 'auto', 'enum' => ['auto', 'shortcode']],
                    'priority'             => ['required' => false, 'type' => 'integer', 'default' => 10],
                    'shortcodeAttributes'  => ['required' => false, 'type' => 'array', 'default' => [], 'items' => ['type' => 'string']],
                ],
            ],
        ]);

        register_rest_route('loopress/v1', '/snippets/(?P<id>\d+)', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_snippet'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => $this->idArg(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'update_snippet'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => array_merge($this->idArg(), [
                    'name'                 => ['required' => false, 'type' => 'string'],
                    'code'                 => ['required' => false, 'type' => 'string'],
                    'type'                 => ['required' => false, 'type' => 'string', 'enum' => ['php', 'js', 'css', 'html', 'text']],
                    'active'               => ['required' => false, 'type' => 'boolean'],
                    'description'          => ['required' => false, 'type' => 'string'],
                    'tags'                 => ['required' => false, 'type' => 'array', 'items' => ['type' => 'string']],
                    'location'             => ['required' => false, 'type' => 'string', 'enum' => self::LOCATIONS],
                    'insertMethod'         => ['required' => false, 'type' => 'string', 'enum' => ['auto', 'shortcode']],
                    'priority'             => ['required' => false, 'type' => 'integer'],
                    'shortcodeAttributes'  => ['required' => false, 'type' => 'array', 'items' => ['type' => 'string']],
                ]),
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'delete_snippet'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => $this->idArg(),
            ],
        ]);
    }

    public function get_snippets(): WP_REST_Response
    {
        return $this->whenActive(self::READ_STATUSES, fn(): WP_REST_Response => new WP_REST_Response(
            array_map(static fn(SnippetData $s): array => $s->toArray(), $this->snippetService->getSnippets()),
            200,
        ));
    }

    public function get_snippet(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(self::READ_STATUSES, fn(): WP_REST_Response => new WP_REST_Response(
            ($this->snippetService->getSnippet(Narrow::int($request->get_param('id'))) ?? throw new NotFoundException(self::NOT_FOUND))->toArray(),
            200,
        ));
    }

    public function create_snippet(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(self::WRITE_STATUSES, function () use ($request): WP_REST_Response {
            $snippet = $this->snippetService->createSnippet(SnippetData::fromArray([
                'name'                => $request->get_param('name'),
                'code'                => $request->get_param('code'),
                'type'                => $request->get_param('type'),
                'active'              => $request->get_param('active'),
                'description'         => $request->get_param('description'),
                'tags'                => $request->get_param('tags'),
                'location'            => $request->get_param('location'),
                'insertMethod'        => $request->get_param('insertMethod'),
                'priority'            => $request->get_param('priority'),
                'shortcodeAttributes' => $request->get_param('shortcodeAttributes'),
            ]));

            return new WP_REST_Response($snippet->toArray(), 201);
        });
    }

    public function update_snippet(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(self::WRITE_STATUSES, function () use ($request): WP_REST_Response {
            $data = array_filter([
                'name'                => $request->get_param('name'),
                'code'                => $request->get_param('code'),
                'type'                => $request->get_param('type'),
                'active'              => $request->get_param('active'),
                'description'         => $request->get_param('description'),
                'tags'                => $request->get_param('tags'),
                'location'            => $request->get_param('location'),
                'insertMethod'        => $request->get_param('insertMethod'),
                'priority'            => $request->get_param('priority'),
                'shortcodeAttributes' => $request->get_param('shortcodeAttributes'),
            ], fn($v): bool => $v !== null);

            $snippet = $this->snippetService->updateSnippet(
                Narrow::int($request->get_param('id')),
                SnippetData::fromArray($data),
                Revision::expected($request->get_param('expectedRevision')),
            );

            return new WP_REST_Response(($snippet ?? throw new NotFoundException(self::NOT_FOUND))->toArray(), 200);
        });
    }

    public function delete_snippet(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(self::DELETE_STATUSES, function () use ($request): WP_REST_Response {
            if (!$this->snippetService->deleteSnippet(Narrow::int($request->get_param('id')))) {
                throw new NotFoundException(self::NOT_FOUND);
            }

            return new WP_REST_Response(null, 204);
        });
    }

    /**
     * @param array<class-string<\Throwable>, int<100, 599>> $statuses
     * @param callable(): WP_REST_Response $handler
     */
    private function whenActive(array $statuses, callable $handler): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($handler): WP_REST_Response {
            if (!$this->snippetService->isActive()) {
                throw new NoActiveSnippetPluginException('No supported snippet plugin is active');
            }

            return $handler();
        }, $statuses);
    }

    /** @return array<string, mixed> */
    private function idArg(): array
    {
        return [
            'id' => [
                'required'          => true,
                'sanitize_callback' => 'absint',
                'validate_callback' => fn(mixed $v): bool => is_numeric($v) && $v > 0,
            ],
        ];
    }
}
