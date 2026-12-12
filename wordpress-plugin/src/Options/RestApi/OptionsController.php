<?php

declare(strict_types=1);

namespace Loopress\Options\RestApi;

use Loopress\Infrastructure\AmbiguousPostSlugException;
use Loopress\Infrastructure\InvalidRequestException;
use Loopress\Infrastructure\Narrow;
use Loopress\Infrastructure\NotFoundException;
use Loopress\Infrastructure\Revision;
use Loopress\Options\Exception\ProtectedOptionException;
use Loopress\Options\Exception\ReservedOptionNameException;
use Loopress\Options\Exception\UnresolvedOptionReferenceException;
use Loopress\Options\Exception\UnsupportedOptionValueException;
use Loopress\Options\Service\OptionReferences;
use Loopress\Options\Service\OptionsService;
use Loopress\RestApi\MapsServiceExceptions;
use Loopress\RestApi\RequiresManageOptionsCapability;
use WP_REST_Request;
use WP_REST_Response;

/** @psalm-api */
final class OptionsController
{
    use MapsServiceExceptions;
    use RequiresManageOptionsCapability;

    private const STATUSES = [
        ReservedOptionNameException::class        => 409,
        ProtectedOptionException::class           => 403,
        UnsupportedOptionValueException::class    => 422,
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
    public function list_options(): WP_REST_Response
    {
        return $this->mapServiceExceptions(
            fn(): WP_REST_Response => new WP_REST_Response($this->optionsService->listOptionNames(), 200),
            self::STATUSES,
        );
    }

    public function get_option(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            // `refs` (see OptionReferences) arrives JSON-encoded in the query string on a GET.
            $rawRefs = $request->get_param('refs');
            $refs    = $this->refs($rawRefs === null ? [] : json_decode(Narrow::string($rawRefs), true));
            $option  = $this->optionsService->getOption($this->optionName($request))
                ?? throw new NotFoundException('Option not found');

            // `revision` stays the stored value's: it is only ever compared against a later read.
            $option['value'] = OptionReferences::toPaths($option['value'], $refs);

            return new WP_REST_Response($option, 200);
        }, self::STATUSES);
    }

    public function update_option(WP_REST_Request $request): WP_REST_Response
    {
        return $this->mapServiceExceptions(function () use ($request): WP_REST_Response {
            // get_json_params() returns whatever json_decode() produced, a scalar included:
            // is_array() first, array_key_exists() would throw a TypeError on one.
            $body = $request->get_json_params();
            if (!is_array($body) || !array_key_exists('value', $body)) {
                throw new InvalidRequestException('Request body must include a "value".');
            }

            // A wrong autoload type falls back to "unspecified"; a wrong expectedRevision is refused.
            $autoload         = isset($body['autoload']) && is_string($body['autoload']) ? $body['autoload'] : null;
            $expectedRevision = Revision::expected($body['expectedRevision'] ?? null);
            $refs             = $this->refs($body['refs'] ?? []);

            $name   = $this->optionName($request);
            $option = $this->optionsService->updateOption($name, OptionReferences::toIds($body['value'], $refs), $autoload, $expectedRevision);
            $option['value'] = OptionReferences::toPaths($option['value'], $refs);

            return new WP_REST_Response($option, 200);
        }, self::STATUSES);
    }

    // The CLI percent-encodes the name into the path (`my%20option`), and WordPress hands the
    // route's raw segment over without decoding it: read as is, a name with a space or a non-ASCII
    // character would be written under its encoded form, a new option on every push.
    private function optionName(WP_REST_Request $request): string
    {
        return rawurldecode(Narrow::string($request->get_param('name')));
    }

    /** @return array<string, string> */
    private function refs(mixed $raw): array
    {
        $invalid = new InvalidRequestException('If present, "refs" must map a value path to a post type, e.g. {"purchase_page": "page"}.');
        if (!is_array($raw)) {
            throw $invalid;
        }

        $refs = [];
        foreach ($raw as $path => $postType) {
            if (!is_string($path) || $path === '' || !is_string($postType) || $postType === '') {
                throw $invalid;
            }
            $refs[$path] = $postType;
        }

        return $refs;
    }

    public function delete_option(WP_REST_Request $request): WP_REST_Response
    {
        $name = $this->optionName($request);

        return $this->mapServiceExceptions(function () use ($name): WP_REST_Response {
            if ($this->optionsService->getOption($name) === null) {
                throw new NotFoundException('Option not found');
            }

            $this->optionsService->deleteOption($name);

            return new WP_REST_Response(['name' => $name, 'deleted' => true], 200);
        }, self::STATUSES);
    }
}
