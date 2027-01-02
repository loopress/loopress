<?php

declare(strict_types=1);

namespace Loopress\Api\RestApi;

use Loopress\Api\ApiNamespace;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\Narrow;
use Loopress\Shared\RestApi\MapsServiceExceptions;
use Loopress\Shared\RestApi\RequiresCodeCapability;
use Loopress\Shared\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

// phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).

/** @psalm-api */
final readonly class ApiNamespaceController
{
    use MapsServiceExceptions;
    use RequiresCodeCapability;
    use RequiresManageOptionsCapability;

    /** @psalm-api built by the DI container */
    public function __construct(private ApiDirectory $directory) {}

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
                    // Route files the same push removes, left out of the checks on those that stay.
                    'prune' => [
                        'type'    => 'array',
                        'items'   => ['type' => 'string'],
                        'default' => [],
                    ],
                    // Set by the CLI when a failed push puts the previous namespace back.
                    'restore' => [
                        'type'    => 'boolean',
                        'default' => false,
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

        $pruned = array_filter((array) $request->get_param('prune'), is_string(...));

        $restore = (bool) $request->get_param('restore');

        // Under the route files' lock: no push may add a file between the check and the write.
        return $this->mapServiceExceptions(fn(): WP_REST_Response => $this->directory->exclusively(function () use ($namespace, $pruned, $restore): WP_REST_Response {
            $server = rest_get_server();
            if (
                ApiNamespace::takenByOthers($namespace, $server->get_namespaces())
                && !ApiNamespace::servesOnlyLoopress($namespace, $server->get_routes($namespace))
            ) {
                throw new InvalidRequestException(sprintf('"%s" is already registered on this site by WordPress or another plugin: routes there would replace its endpoints. Pick another route.namespace.', $namespace));
            }

            $current = ApiNamespace::current();
            if ($namespace !== $current) {
                $this->assertRouteFilesFit($namespace, $pruned, $restore);
                update_option(ApiNamespace::PREVIOUS_OPTION, $current, false);
            }
            update_option(ApiNamespace::OPTION, $namespace);

            return new WP_REST_Response(['namespace' => $namespace], 200);
        }));
    }

    // A push only sends changed files: those that stay on the site move with the namespace
    // without going through ApiFilesController's push-time checks again.
    /** @param array<string> $pruned */
    private function assertRouteFilesFit(string $wanted, array $pruned, bool $restore): void
    {
        $server = rest_get_server();
        // A failed push puts the previous namespace back, whoever registered around it since.
        $restoring = $restore && $wanted === get_option(ApiNamespace::PREVIOUS_OPTION);
        $routes    = [];

        foreach (array_diff($this->directory->listSlugs(), $pruned) as $slug) {
            $version = ApiDirectory::version($slug);
            $target  = ApiNamespace::forVersion($version, $wanted);
            $key     = $target . '/' . ApiDirectory::routeSlug($slug);
            if (isset($routes[$key])) {
                throw new InvalidRequestException(sprintf('With "%s", api/%s.php and api/%s.php would resolve to the same route. Keep only one of them, or pick another route.namespace.', $wanted, $routes[$key], $slug));
            }

            $routes[$key] = $slug;
            if ($target === $wanted) {
                continue;
            }

            if (!ApiNamespace::isValid($target)) {
                throw new InvalidRequestException(sprintf('With "%s", api/%s.php would register under "%s", reserved for Loopress\'s own endpoints.', $wanted, $slug, $target));
            }

            if (
                !$restoring
                && in_array($target, $server->get_namespaces(), true)
                && !ApiNamespace::servesOnlyLoopress($target, $server->get_routes($target))
            ) {
                throw new InvalidRequestException(sprintf('With "%s", api/%s.php would register under "%s", already registered on this site by WordPress or another plugin: its endpoints would be replaced. Pick another route.namespace.', $wanted, $slug, $target));
            }
        }
    }
}
