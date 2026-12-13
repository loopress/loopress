<?php

declare(strict_types=1);

namespace Loopress\Form\RestApi;

use Loopress\Form\Exception\FormActiveContentException;
use Loopress\Form\Exception\FormNotificationException;
use Loopress\Form\Exception\NoActiveFormPluginException;
use Loopress\Form\Service\FormService;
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
final class FormController
{
    use MapsServiceExceptions;
    use RequiresManageOptionsCapability;

    private const EMPTY_BODY = 'Request body must be a non-empty JSON object.';

    private const NOT_FOUND = 'Form not found';

    private const STATUSES = [
        NoActiveFormPluginException::class => 409,
        FormNotificationException::class   => 422,
        FormActiveContentException::class  => 422,
    ];

    public function __construct(private FormService $formService) {}

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/forms', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'list_forms'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'POST',
                'callback'            => [$this, 'create_form'],
                'permission_callback' => $this->permissionCallback(),
            ],
        ]);

        register_rest_route('loopress/v1', '/forms/(?P<id>\d+)', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_form'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => $this->idArg(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'update_form'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => $this->idArg(),
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'delete_form'],
                'permission_callback' => $this->permissionCallback(),
                'args'                => $this->idArg(),
            ],
        ]);
    }

    public function list_forms(): WP_REST_Response
    {
        return $this->whenActive(fn(): WP_REST_Response => new WP_REST_Response($this->formService->list(), 200));
    }

    public function get_form(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(fn(): WP_REST_Response => new WP_REST_Response(
            $this->formService->get(Narrow::int($request->get_param('id'))) ?? throw new NotFoundException(self::NOT_FOUND),
            200,
        ));
    }

    public function create_form(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(function () use ($request): WP_REST_Response {
            $data = $request->get_json_params();
            if (!is_array($data) || $data === []) {
                throw new InvalidRequestException(self::EMPTY_BODY);
            }

            return new WP_REST_Response($this->formService->create(Narrow::map($data)), 201);
        });
    }

    public function update_form(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(function () use ($request): WP_REST_Response {
            $data = $request->get_json_params();
            if (!is_array($data)) {
                throw new InvalidRequestException(self::EMPTY_BODY);
            }

            // A control flag, never form content: stripped before the empty-body check, so a body
            // carrying only it is refused instead of forwarded as an update that erases the form.
            $expectedRevision = Revision::expected($data['expectedRevision'] ?? null);
            unset($data['expectedRevision']);
            // A JSON object's members: a numeric key (decoded as an int) is never one of them.
            $data = Narrow::map($data);
            if ($data === []) {
                throw new InvalidRequestException(self::EMPTY_BODY);
            }

            return new WP_REST_Response(
                $this->formService->update(Narrow::int($request->get_param('id')), $data, $expectedRevision) ?? throw new NotFoundException(self::NOT_FOUND),
                200,
            );
        });
    }

    public function delete_form(WP_REST_Request $request): WP_REST_Response
    {
        return $this->whenActive(function () use ($request): WP_REST_Response {
            if (!$this->formService->delete(Narrow::int($request->get_param('id')))) {
                throw new NotFoundException(self::NOT_FOUND);
            }

            return new WP_REST_Response(null, 204);
        });
    }

    /** @param callable(): WP_REST_Response $handler */
    private function whenActive(callable $handler): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($handler): WP_REST_Response {
            if (!$this->formService->isActive()) {
                throw new NoActiveFormPluginException('No supported form plugin is active');
            }

            return $handler();
        }, self::STATUSES);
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
