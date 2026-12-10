<?php

declare(strict_types=1);

namespace Loopress\Options\RestApi;

use Loopress\Infrastructure\AmbiguousPostSlugException;
use Loopress\Infrastructure\Narrow;
use Loopress\Options\Exception\ProtectedOptionException;
use Loopress\Options\Exception\ReservedOptionNameException;
use Loopress\Options\Exception\StaleOptionRevisionException;
use Loopress\Options\Exception\UnresolvedOptionReferenceException;
use Loopress\Options\Exception\UnsupportedOptionValueException;
use Loopress\Options\Service\OptionReferences;
use Loopress\Options\Service\OptionsService;
use Loopress\RestApi\MapsServiceExceptions;
use Loopress\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

final class OptionsController
{
    use MapsServiceExceptions;
    use RequiresManageOptionsCapability;

    private const STATUSES = [
        ReservedOptionNameException::class        => 409,
        ProtectedOptionException::class           => 403,
        UnsupportedOptionValueException::class    => 422,
        StaleOptionRevisionException::class       => 412,
        UnresolvedOptionReferenceException::class => 422,
        AmbiguousPostSlugException::class         => 409,
    ];

    public function __construct(private OptionsService $optionsService) {}

    public function register_routes(): void
    {
        register_rest_route('loopress/v1', '/options', [
            'methods'             => 'GET',
            'callback'            => [$this, 'list_options'],
            'permission_callback' => $this->permissionCallback(),
        ]);

        register_rest_route('loopress/v1', '/options/(?P<name>[^/]+)', [
            [
                'methods'             => 'GET',
                'callback'            => [$this, 'get_option'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'PUT',
                'callback'            => [$this, 'update_option'],
                'permission_callback' => $this->permissionCallback(),
            ],
            [
                'methods'             => 'DELETE',
                'callback'            => [$this, 'delete_option'],
                'permission_callback' => $this->permissionCallback(),
            ],
        ]);
    }

    // Names+autoload only, values never included: this is a discovery endpoint (skim the site's
    // options to find the one you want to track), not a bulk export. Reading a value is a
    // separate, deliberate call to GET /options/{name}.
    //
    // Every call scans active plugins' own PHP source for every option name the (much cheaper)
    // naming guess left unresolved, to find new guesses (roughly 0.3-0.5s on a real site once
    // vendor/tests/languages are pruned from the scan; see OptionsService::listOptionNames()).
    public function list_options(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(
            fn(): WP_REST_Response => new WP_REST_Response($this->optionsService->listOptionNames(), 200),
            self::STATUSES,
        );
    }

    public function get_option(WP_REST_Request $request): WP_REST_Response
    {
        // `refs` (see OptionReferences) arrives JSON-encoded in the query string on a GET.
        $rawRefs = $request->get_param('refs');
        $refs    = $this->refs($rawRefs === null ? [] : json_decode(Narrow::string($rawRefs), true));
        if ($refs === null) {
            return $this->invalidRefsResponse();
        }

        return $this->mapServiceExceptions(function () use ($request, $refs): WP_REST_Response {
            $option = $this->optionsService->getOption(Narrow::string($request->get_param('name')));
            if ($option === null) {
                return new WP_REST_Response(['error' => 'Option not found'], 404);
            }

            // `revision` stays the stored value's: it is only ever compared against a later read.
            $option['value'] = OptionReferences::toPaths($option['value'], $refs);

            return new WP_REST_Response($option, 200);
        }, self::STATUSES);
    }

    public function update_option(WP_REST_Request $request): WP_REST_Response
    {
        $body = $request->get_json_params();
        // get_json_params() returns whatever json_decode() produced: an empty body, a bare
        // `null`, or any other JSON scalar all decode to something array_key_exists() can't
        // accept, which throws rather than returning false. is_array() first keeps this a clean
        // 400 instead of an uncaught TypeError bypassing mapServiceExceptions() below.
        if (!is_array($body) || !array_key_exists('value', $body)) {
            return new WP_REST_Response(['error' => 'Request body must include a "value".'], 400);
        }

        $autoload = isset($body['autoload']) && is_string($body['autoload']) ? $body['autoload'] : null;

        // Unlike autoload (where a wrong type simply falls back to "unspecified"), a malformed
        // expectedRevision must never be silently treated as absent: that would drop the
        // conditional-write precondition entirely, letting a client whose value happened to be
        // sent as e.g. a number bypass #234's protection outright instead of getting a clear error.
        $expectedRevision = $body['expectedRevision'] ?? null;
        if ($expectedRevision !== null && !is_string($expectedRevision)) {
            return new WP_REST_Response(['error' => 'If present, "expectedRevision" must be a string.'], 400);
        }

        $refs = $this->refs($body['refs'] ?? []);
        if ($refs === null) {
            return $this->invalidRefsResponse();
        }

        return $this->mapServiceExceptions(function () use ($request, $body, $autoload, $expectedRevision, $refs): WP_REST_Response {
            $name   = Narrow::string($request->get_param('name'));
            $option = $this->optionsService->updateOption($name, OptionReferences::toIds($body['value'], $refs), $autoload, $expectedRevision);
            $option['value'] = OptionReferences::toPaths($option['value'], $refs);

            return new WP_REST_Response($option, 200);
        }, self::STATUSES);
    }

    /** @return array<string, string>|null null when malformed: refs must map a path to a post type */
    private function refs(mixed $raw): ?array
    {
        if (!is_array($raw)) {
            return null;
        }

        $refs = [];
        foreach ($raw as $path => $postType) {
            if (!is_string($path) || $path === '' || !is_string($postType) || $postType === '') {
                return null;
            }
            $refs[$path] = $postType;
        }

        return $refs;
    }

    private function invalidRefsResponse(): WP_REST_Response
    {
        return new WP_REST_Response(['error' => 'If present, "refs" must map a value path to a post type, e.g. {"purchase_page": "page"}.'], 400);
    }

    public function delete_option(WP_REST_Request $request): WP_REST_Response
    {
        $name = Narrow::string($request->get_param('name'));

        return $this->mapServiceExceptions(function () use ($name): WP_REST_Response {
            if ($this->optionsService->getOption($name) === null) {
                return new WP_REST_Response(['error' => 'Option not found'], 404);
            }

            $this->optionsService->deleteOption($name);

            return new WP_REST_Response(['name' => $name, 'deleted' => true], 200);
        }, self::STATUSES);
    }
}
