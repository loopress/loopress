<?php

declare(strict_types=1);

namespace Loopress\Api\RestApi;

use Loopress\Api\ApiNamespace;
use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\Narrow;
use Loopress\Shared\RestApi\MapsServiceExceptions;
use Loopress\Shared\RestApi\RequiresCodeCapability;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

// phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).

/** @psalm-api */
final class ApiNamespaceController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/api-namespace', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_namespace'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'update_namespace'],
                'permission_callback' => $this->codePermissionCallback(),
                'args'                => [
                    'namespace' => [
                        'required'          => true,
                        'validate_callback' => static fn(mixed $value): bool => ApiNamespace::isValid($value),
                    ],
                ],
            ],
        ]);
    }

    public function get_namespace(): WP_REST_Response
    {
        return new WP_REST_Response(['namespace' => ApiNamespace::current()], 200);
    }

    public function update_namespace(WP_REST_Request $request): WP_REST_Response
    {
        $namespace = Narrow::string($request->get_param('namespace'));

        return $this->mapServiceExceptions(static function () use ($namespace): WP_REST_Response {
            $server = rest_get_server();
            if (
                ApiNamespace::takenByOthers($namespace, $server->get_namespaces())
                && !ApiNamespace::servesOnlyLoopress($namespace, $server->get_routes($namespace))
            ) {
                throw new InvalidRequestException(sprintf('"%s" is already registered on this site by WordPress or another plugin: routes there would replace its endpoints. Pick another route.namespace.', $namespace));
            }

            $current = ApiNamespace::current();
            if ($namespace !== $current) {
                update_option(ApiNamespace::PREVIOUS_OPTION, $current, false);
            }
            update_option(ApiNamespace::OPTION, $namespace);

            return new WP_REST_Response(['namespace' => $namespace], 200);
        });
    }
}
