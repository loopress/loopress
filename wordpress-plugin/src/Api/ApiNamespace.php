<?php

declare(strict_types=1);

namespace Loopress\Api;

/**
 * Single source of truth for the developer-facing REST namespace (default loopress-api/v1,
 * where a pushed api/hello.php becomes loopress-api/v1/hello), shared between RouteLoader's
 * boot-time registration and ApiNamespaceController's REST reads/writes. Distinct from
 * loopress/v1, the fixed namespace every Loopress-owned management endpoint uses (api-files,
 * sentry/consent, settings...): that one is never configurable, only the namespace a
 * developer's own routes register under is.
 */
final class ApiNamespace
{
    public const string OPTION = 'loopress_api_namespace';
    public const string DEFAULT = 'loopress-api/v1';
    // The namespace before the last change: a route push that fails after moving the namespace
    // puts this one back, which RouteLoader no longer registers at that point.
    public const string PREVIOUS_OPTION = 'loopress_api_namespace_previous';

    // Set on every developer route's endpoints, WordPress keeps unknown keys.
    public const string ROUTE_MARKER = 'loopress_route';

    // Reserved for Loopress's own management endpoints; pointing developer routes here would
    // silently collide with api-files/sentry/settings.
    private const string RESERVED = 'loopress/v1';

    // WordPress core's own namespaces (wp/v2, oembed/1.0, wp-site-health/v1): routes there would
    // replace core endpoints, `GET /wp/v2/posts` turned into a developer route.
    private const array CORE_PREFIXES = ['wp', 'oembed', 'wp-site-health'];

    private const string PATTERN = '/^[a-z][a-z0-9-]*\/v[0-9]+$/';

    /** @return non-falsy-string */
    public static function current(): string
    {
        $value = get_option(self::OPTION, self::DEFAULT);

        // A malformed stored value (only reachable via a direct DB edit, update_namespace()
        // already validates) must never break every route at boot: fall back to the closed
        // default rather than register_rest_route() with garbage.
        return self::isValid($value) ? $value : self::DEFAULT;
    }

    /**
     * The namespace of a route file: the current one, its version replaced by the file's '.vN'
     * suffix when it has one. The result can be the reserved namespace (loopress/v2 configured,
     * '.v1' suffix), so callers still check isValid().
     *
     * @param string|null $base the namespace to derive from, the current one when null
     */
    public static function forVersion(?string $version, ?string $base = null): string
    {
        $current = $base ?? self::current();

        return $version === null ? $current : explode('/', $current)[0] . '/v' . $version;
    }

    /**
     * Whether every route registered in the namespace is a developer route Loopress registered,
     * as a '.vN' file makes one. The namespace's own index, added by WordPress, is not a route.
     *
     * @param array<array-key, mixed> $routes rest_get_server()->get_routes($namespace)
     */
    public static function servesOnlyLoopress(string $name, array $routes): bool
    {
        unset($routes['/' . $name]);

        foreach ($routes as $handlers) {
            foreach ((array) $handlers as $handler) {
                if (!is_array($handler) || !isset($handler[self::ROUTE_MARKER])) {
                    return false;
                }
            }
        }

        return $routes !== [];
    }

    /**
     * @phpstan-assert-if-true non-falsy-string $value PATTERN anchors on [a-z], so a match
     * can never be empty or "0".
     */
    public static function isValid(mixed $value): bool
    {
        return is_string($value)
            && $value !== self::RESERVED
            && preg_match(self::PATTERN, $value) === 1
            && !in_array(explode('/', $value)[0], self::CORE_PREFIXES, true);
    }

    /**
     * A namespace something else registered on this site (another plugin, core): routes there
     * would take over its endpoints. The current one is Loopress's own (RouteLoader registered
     * it on an earlier push), so pushing it again passes, and so does the one before it, for a
     * failed route push to restore it.
     *
     * @param array<string> $registered rest_get_server()->get_namespaces()
     */
    public static function takenByOthers(string $value, array $registered): bool
    {
        return $value !== self::current()
            && $value !== get_option(self::PREVIOUS_OPTION)
            && in_array($value, $registered, true);
    }
}
