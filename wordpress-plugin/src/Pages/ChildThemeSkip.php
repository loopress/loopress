<?php

declare(strict_types=1);

namespace Loopress\Pages;

use Loopress\Shared\Narrow;

/**
 * Keeps `lps theme child rollback` working when the child theme's functions.php is fatal, which
 * answers 500 on every URL, REST API included. The CLI then sends the HEADER, and this request runs
 * with the parent theme's files. Plugins load before the theme, so register() is early enough.
 *
 * Only on the routes that rollback uses: on any other, what the child registers (menu locations,
 * post types) would be missing, and a push would take it for deleted. The active theme's name does not
 * change, and the routes keep their own permission check.
 */
final class ChildThemeSkip
{
    public const string HEADER = 'X-Loopress-Skip-Child-Theme';

    private const string SERVER_KEY = 'HTTP_X_LOOPRESS_SKIP_CHILD_THEME';

    // Whole routes, and their exact spelling: anything WordPress may resolve another way loads the child.
    private const string ROUTES = '#^/loopress/v1/(?:capabilities|child-theme(?:/files)?|snapshots(?:/\d+)?)/?$#D';

    public function register(): void
    {
        // wp-login.php, admin-ajax.php and the other entry points never serve the REST API, whatever
        // their URL says: only index.php uses themes.
        if (wp_using_themes() && $this->isRequested()) {
            add_filter('stylesheet_directory', static fn(): string => get_template_directory(), PHP_INT_MAX);
        }
    }

    public function isRequested(): bool
    {
        return ($_SERVER[self::SERVER_KEY] ?? null) === '1' && preg_match(self::ROUTES, $this->route()) === 1;
    }

    // The REST route WordPress will serve, in the order of WP::parse_request(): a rest_route
    // parameter wins over the path, so a path alone never proves which route runs.
    private function route(): string
    {
        // phpcs:disable WordPress.Security.NonceVerification -- only tells which route is asked for, before WordPress routes the request; the route checks the permission
        foreach ([$_POST, $_GET] as $parameters) {
            if (isset($parameters['rest_route'])) {
                // phpcs:ignore WordPress.Security.ValidatedSanitizedInput -- only compared with a fixed list of routes
                return is_string($parameters['rest_route']) ? $parameters['rest_route'] : '';
            }
        }
        // phpcs:enable WordPress.Security.NonceVerification

        // With Plain permalinks, WordPress does not serve the REST API under a path.
        if (Narrow::string(get_option('permalink_structure')) === '') {
            return '';
        }

        // phpcs:ignore WordPress.Security.ValidatedSanitizedInput -- only compared with a fixed list of routes
        $uri  = is_string($_SERVER['REQUEST_URI'] ?? null) ? $_SERVER['REQUEST_URI'] : '';
        $path = explode('?', $uri, 2)[0];
        $home = rtrim((string) wp_parse_url(home_url(), PHP_URL_PATH), '/');

        foreach (["{$home}/", "{$home}/index.php/"] as $base) {
            $prefix = $base . trim(rest_get_url_prefix(), '/');
            if (str_starts_with($path, "{$prefix}/")) {
                return substr($path, strlen($prefix));
            }
        }

        return '';
    }
}
