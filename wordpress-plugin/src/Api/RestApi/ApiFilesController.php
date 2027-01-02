<?php

declare(strict_types=1);

namespace Loopress\Api\RestApi;

use Loopress\Api\ApiNamespace;
use Loopress\Api\Infrastructure\ApiDirectory;
use Loopress\Api\Infrastructure\PermissionScanner;
use Loopress\Shared\AbstractFilesController;

/**
 * Management endpoint used by `lps api push`/`pull`/`list`, distinct from the custom routes a
 * pushed file itself exposes (see RouteLoader, registered under loopress-api/v1 instead of
 * loopress/v1 to avoid a namespace collision). See AbstractFilesController for the behaviour.
 */
final class ApiFilesController extends AbstractFilesController
{
    /** @psalm-api built by the DI container */
    public function __construct(private readonly ApiDirectory $directory) {}

    protected function directory(): ApiDirectory
    {
        return $this->directory;
    }

    /** @return non-falsy-string */
    protected function routePath(): string
    {
        return '/api-files';
    }

    // A slash-separated path of segments, each either lowercase kebab-case or a bracketed
    // dynamic segment name (e.g. 'invoice-pdf/[order_id]'). The bracket alternative's first
    // char is restricted the same way as RouteLoader::DYNAMIC_SEGMENT_PATTERN: a leading digit
    // would push cleanly but produce a route that silently never matches any request (see that
    // constant's own comment). The last segment may carry a '.vN' version suffix, the only '.'
    // allowed, so no '..' can form.
    /** @return non-empty-string */
    protected static function filenamePattern(): string
    {
        return '/^(?:[a-z0-9-]+|\[[A-Za-z_]\w*\])(?:\/(?:[a-z0-9-]+|\[[A-Za-z_]\w*\]))*(?:\.v[1-9][0-9]*)?\z/';
    }

    // A root 'index', versioned or not, is refused: api/index.php is the anti-listing guard ApiDirectory writes
    // itself (and never lists), and as a route it would claim '/', the namespace discovery
    // index WP already serves. A nested 'orders/index' is fine, it is the /orders route.
    public static function isValidFilename(mixed $value): bool
    {
        return parent::isValidFilename($value) && is_string($value) && preg_match('/^index(\.v[1-9][0-9]*)?\z/', $value) !== 1;
    }

    protected function pathCollision(string $filename, string $otherSlug): ?string
    {
        if (ApiDirectory::routeSlug($filename) !== ApiDirectory::routeSlug($otherSlug)) {
            return null;
        }

        // Same path: one route only if both also end up in the same namespace.
        $version      = ApiDirectory::version($filename);
        $otherVersion = ApiDirectory::version($otherSlug);
        if ($version !== $otherVersion && ApiNamespace::forVersion($version) !== ApiNamespace::forVersion($otherVersion)) {
            return null;
        }

        return "api/{$filename}.php and api/{$otherSlug}.php resolve to the same route. Keep only one of them.";
    }

    // A '.vN' suffix derives a namespace route.namespace's own checks never saw.
    protected function filenameRefusal(string $filename): ?string
    {
        $namespace = ApiNamespace::forVersion(ApiDirectory::version($filename));
        if (ApiDirectory::version($filename) === null || $namespace === ApiNamespace::current()) {
            return null;
        }

        if (!ApiNamespace::isValid($namespace)) {
            return "api/{$filename}.php would register under \"{$namespace}\", reserved for Loopress's own endpoints.";
        }

        $server = rest_get_server();
        if (
            in_array($namespace, $server->get_namespaces(), true)
            && !ApiNamespace::servesOnlyLoopress($namespace, $server->get_routes($namespace))
        ) {
            return "api/{$filename}.php would register under \"{$namespace}\", already registered on this site by WordPress or another plugin: its endpoints would be replaced. Pick another version.";
        }

        return null;
    }

    // Flags a route whose permission is open: `#[Permission(public: true)]` on the class or a
    // verb method means the route runs for anyone on the internet, with no authentication.
    // Detected lexically from the source, see PermissionScanner for the blind spots.
    // Hooks have no permission concept, so HookFilesController does not override this.
    /**
     * @param array<string, mixed> $entry
     * @return array<string, mixed>
     */
    protected function annotateEntry(array $entry, string $rawContent): array
    {
        $entry['public'] = PermissionScanner::declaresOpenRoute($rawContent);
        return $entry;
    }
}
