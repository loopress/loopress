<?php

/**
 * Plugin Name: Loopress Dev
 * Description: Push and pull ACF field groups, forms, menus, post types, taxonomies, roles and options with the Loopress CLI and keep them in Git.
 * Version: 2026.25.0
 * Requires PHP: 8.3
 * Author: jean-smaug
 * Text Domain: loopress
 * License: GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 */

if (!defined('ABSPATH')) {
    exit;
}

// Registered unconditionally, ahead of the coexistence guard below: WordPress only ever
// invokes this callback when THIS file's own plugin is the one being activated, so it must
// not depend on the guard's early return. If it were registered after the guard, activating
// Loopress Full while Loopress Light is already active would hit the guard first (Loopress
// Light's file loads first alphabetically and already defined LOOPRESS_VERSION) and this
// hook would never be registered, silently breaking the automatic Loopress Light deactivation.
register_activation_hook(__FILE__, function () {
    /* LOOPRESS_FULL_START */
    // Loopress Full replaces Loopress Light: deactivate the Light edition on activation so
    // the coexistence guard below never fires during a normal upgrade.
    if (function_exists('deactivate_plugins')) {
        deactivate_plugins('loopress-light/loopress.php');
    }
    /* LOOPRESS_FULL_END */
    do_action('litespeed_purge_all');
});

// Guards against this file's remaining side effects (constants, the autoloader require,
// the plugins_loaded registration) running twice in the same PHP process. This happens in
// practice with `wp plugin install --force --activate` over an already-active install:
// WordPress's normal bootstrap already loaded the previously-active build once, and
// activate_plugin()'s include_once of the just-replaced file can execute a second time
// (deleting and recreating a file at the same path mid-process can bypass include_once's
// deduplication). Guards on LOOPRESS_PLUGIN_URL rather than LOOPRESS_VERSION below: an
// older already-active build may predate LOOPRESS_VERSION, but has always defined this one.
if (defined('LOOPRESS_PLUGIN_URL')) {
    return;
}

// Both editions of the plugin (Loopress Light and Loopress Full, see scripts/build-flavor.cjs)
// define this constant: if it is already defined, another edition is active and this one
// stands down entirely, otherwise both would register the same REST routes and admin menu.
if (defined('LOOPRESS_VERSION')) {
    add_action('admin_notices', function () {
        echo '<div class="notice notice-error"><p>';
        echo esc_html__(
            'Two editions of Loopress are active at the same time. Deactivate one of them: Loopress Full fully replaces Loopress Light.',
            'loopress'
        );
        echo '</p></div>';
    });
    return;
}

// The PHP versions this build runs on. LOOPRESS_MIN_PHP is the `Requires PHP` header above and in
// both readme.txt files (Plugin Check compares them). The next minimum, the month its first
// release ships and the end of security support of the current minimum are announced on the
// plugin's admin page (AdminPageModule) to sites still below it. Guarded: a second edition
// active on a server below the minimum reaches this line too.
if (!defined('LOOPRESS_MIN_PHP')) {
    define('LOOPRESS_MIN_PHP', '8.3');
    define('LOOPRESS_NEXT_MIN_PHP', '8.4');
    define('LOOPRESS_NEXT_MIN_PHP_FROM', '2028-01-01');
    define('LOOPRESS_MIN_PHP_SECURITY_END', '2027-12-31');
}

// Before the autoloader: below the minimum, the classes may not even parse, so the plugin stands
// down with a notice instead of taking the site down. The last net for a build that reached a
// server too old for it anyway (a zip uploaded by hand, an updater that ignores Requires PHP).
// PHP parses this whole file before running the check, so it keeps to PHP 7.4 syntax (arrow
// functions are the newest it uses): never a typed constant, enum or readonly here.
if (version_compare(PHP_VERSION, LOOPRESS_MIN_PHP, '<')) {
    add_action('admin_notices', function () {
        if (!current_user_can('activate_plugins')) {
            return;
        }
        echo '<div class="notice notice-error"><p>';
        echo esc_html(sprintf(
            /* translators: 1: the PHP version Loopress needs, e.g. 8.2. 2: the PHP version the server runs, e.g. 8.1.27. */
            __('Loopress needs PHP %1$s or newer, this server runs PHP %2$s. Loopress stays inactive until the site moves to a newer PHP: ask your host.', 'loopress'),
            LOOPRESS_MIN_PHP,
            PHP_VERSION
        ));
        echo '</p></div>';
    });
    return;
}

// Read from the Version header above rather than duplicated as a literal: a hardcoded copy
// only stays correct as long as scripts/sync-version.js runs on every bump, and drifting from
// the header is exactly how this constant used to go stale.
define('LOOPRESS_VERSION', get_file_data(__FILE__, ['Version' => 'Version'])['Version'] ?? '');
define('LOOPRESS_PLUGIN_URL', plugin_dir_url(__FILE__));
define('LOOPRESS_PLUGIN_PATH', plugin_dir_path(__FILE__));
define('LOOPRESS_PLUGIN_SLUG', dirname(plugin_basename(__FILE__)));
// Running from the repo (e.g. a dev site symlinked to it) rather than a release zip:
// build-flavor.cjs rewrites this to false in every packaged zip. The committed Version header is
// stale here (synced only at release), so the usage ping stays off and the admin shows "dev".
define('LOOPRESS_SOURCE_CHECKOUT', true);

require_once plugin_dir_path(__FILE__) . 'vendor/autoload.php';

use Loopress\Plugin;

/* LOOPRESS_FULL_START */
// Stripped from the Loopress Light wordpress.org build by scripts/build-flavor.cjs, together
// with src/Dependencies/, src/Update/, src/Snippets/, src/Api/, src/Blocks/ and uninstall.php: the Light
// artifact must not contain any reference to these Full features, even inactive ones.
// Snippets and Api in particular: wordpress.org rejected Loopress Light over this exact
// capability (REST endpoints that remotely deploy arbitrary executable code), regardless of
// the auth/capability checks in front of it; Api and Apps follow the same rule (a bundled
// SPA runs on the site's own origin in every visitor's browser). Hooks is the same rule again,
// if anything more directly: it binds arbitrary developer PHP straight into WP core's own
// action/filter hooks, unconditionally, for every visitor. Pages ships raw HTML (which can
// carry <script>) straight into the site's pages, close enough to count as the same thing.
foreach (['Sentry', 'Dependencies', 'Update', 'Snippets', 'Api', 'Hooks', 'Blocks', 'Apps', 'Settings', 'Pages', 'TempAdmin', 'SiteReport', 'Uninstall', 'Logs'] as $loopressFullFeature) {
    /** @var class-string<\Loopress\Contract\FeatureProvider> $loopressFullFeatureClass */
    $loopressFullFeatureClass = "\\Loopress\\{$loopressFullFeature}\\Feature";
    add_filter('loopress_feature_definitions', fn(array $definitions): array => array_merge($definitions, $loopressFullFeatureClass::definitions()));
    add_filter('loopress_module_classes', fn(array $classes): array => array_merge($classes, $loopressFullFeatureClass::moduleClasses()));
}
// Same hook and priority as the boot below, registered first.
add_action('plugins_loaded', [\Loopress\Logs\RequestLog::class, 'boot'], 1);
// What `loopress/v1/capabilities` reports, read by the CLI to tell the editions apart. `modules`
// gains the features above the CLI has commands for (Sentry, Update, Settings, TempAdmin, SiteReport have none).
add_filter('loopress_capabilities', fn(array $capabilities): array => array_merge($capabilities, [
    'edition' => 'full',
    'modules' => array_merge((array) ($capabilities['modules'] ?? []), ['api', 'apps', 'blocks', 'dependencies', 'hooks', 'pages', 'snippets']),
]));
// Full keeps the Loopress admin bar node on the front end too, Light shows it in wp-admin only.
add_filter('loopress_admin_bar_on_front_end', '__return_true');
/* LOOPRESS_FULL_END */

// Booting on plugins_loaded rather than at file inclusion; priority 1 because snippet
// plugins execute user snippets on this same hook at their default priority, and the
// plugin's modules must be registered before that.
add_action('plugins_loaded', function () {
    \Loopress\Shared\Profiler::boot();
    return \Loopress\Shared\Profiler::measure('loopress boot', static fn(): Plugin => new Plugin());
}, 1);
