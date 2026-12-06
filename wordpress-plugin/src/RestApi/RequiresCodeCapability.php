<?php

declare(strict_types=1);

namespace Loopress\RestApi;

use WP_Error;

// For the routes that write code or files outside the database (hooks, API routes, blocks,
// apps, Composer, snippets, the child theme, theme activation). On a single site they need the
// same capability as every other route. On a multisite network they need a super admin too:
// wp-content/loopress/ and the theme root are shared by every site of the network, so a
// sub-site administrator writing there would change all of them. Kept outside every Full-only
// src/ directory, like RequiresManageOptionsCapability, so both editions can use it.
trait RequiresCodeCapability
{
    /** @return callable(mixed...): (bool|WP_Error) */
    private function codePermissionCallback(string $capability = 'manage_options'): callable
    {
        return static function () use ($capability): bool|WP_Error {
            if (!current_user_can($capability)) {
                return false;
            }

            if (is_multisite() && !is_super_admin()) {
                return new WP_Error(
                    'loopress_multisite_super_admin_required',
                    'On a multisite network, only a super admin can change code or themes with Loopress: every site of the network shares the same hooks, routes, blocks, apps, Composer dependencies and themes.',
                    ['status' => 403],
                );
            }

            return true;
        };
    }
}
