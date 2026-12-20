<?php

declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';

// Under Infection, keep the mutant visible to tests that pull in brain/monkey (Patchwork).
// No-op outside a mutation run. See the class docblock for the full story.
require_once __DIR__ . '/InfectionPatchworkBridge.php';
\Loopress\Tests\InfectionPatchworkBridge::install();

require_once __DIR__ . '/Stubs/WpRestStubs.php';

// WordPress core time constant. GithubReleaseChecker's CACHE_TTL class constant references
// it, and PHP resolves that reference the first time the constant is actually read, which
// for these tests is real test runtime, not just static analysis (already covered for that
// case by psalm-stubs.php).
if (!defined('HOUR_IN_SECONDS')) {
    define('HOUR_IN_SECONDS', 60 * 60);
}

// Same reasoning as HOUR_IN_SECONDS above; PackagistClient's CACHE_TTL references it.
if (!defined('MINUTE_IN_SECONDS')) {
    define('MINUTE_IN_SECONDS', 60);
}

// Same reasoning as HOUR_IN_SECONDS above; ComposerService's vendor-exposure check caches
// against it.
if (!defined('DAY_IN_SECONDS')) {
    define('DAY_IN_SECONDS', 24 * 60 * 60);
}

// Normally defined in loopress.php (outside src/, not autoloaded); UpdateController compares
// against it at real test runtime too, same reasoning as HOUR_IN_SECONDS above.
if (!defined('LOOPRESS_VERSION')) {
    define('LOOPRESS_VERSION', '2026.7.0');
}

// WordPress core $wpdb result-format constant. OptionsService references it at real test
// runtime (passed straight through to the FakeOptionsWpdb double), same reasoning as HOUR_IN_SECONDS.
if (!defined('ARRAY_A')) {
    define('ARRAY_A', 'ARRAY_A');
}

// WordPress core get_*_by() output-format constant, same reasoning as ARRAY_A above.
if (!defined('OBJECT')) {
    define('OBJECT', 'OBJECT');
}

// ContainerFactory only compiles the PHP-DI container to disk outside WP_DEBUG; forcing
// it on here keeps test runs from writing a compiled container to disk.
if (!defined('WP_DEBUG')) {
    define('WP_DEBUG', true);
}

// Normally defined in loopress.php (outside src/, not autoloaded); SentryModule::isOwnEvent()
// compares stack frame paths against it at real test runtime, same reasoning as LOOPRESS_VERSION
// above. Matches the value already used for static analysis in psalm-stubs.php.
if (!defined('LOOPRESS_PLUGIN_PATH')) {
    define('LOOPRESS_PLUGIN_PATH', '/var/www/html/wp-content/plugins/loopress/');
}

// Normally defined in loopress.php (outside src/, not autoloaded); PluginUpdater reads it
// at real test runtime too, same reasoning as LOOPRESS_VERSION above.
if (!defined('LOOPRESS_PLUGIN_SLUG')) {
    define('LOOPRESS_PLUGIN_SLUG', 'loopress-full');
}

// Normally defined in loopress.php; false so the usage ping and admin data behave as in a
// release zip, same reasoning as LOOPRESS_VERSION above.
if (!defined('LOOPRESS_SOURCE_CHECKOUT')) {
    define('LOOPRESS_SOURCE_CHECKOUT', false);
}

// Normally defined in loopress.php, next to its PHP version guard; AdminPageModule hands them to
// the admin page.
if (!defined('LOOPRESS_MIN_PHP')) {
    define('LOOPRESS_MIN_PHP', '8.3');
    define('LOOPRESS_NEXT_MIN_PHP', '8.4');
    define('LOOPRESS_NEXT_MIN_PHP_FROM', '2028-01-01');
    define('LOOPRESS_MIN_PHP_SECURITY_END', '2027-12-31');
}

// Normally defined in loopress.php (outside src/, not autoloaded); AdminPageModule builds the
// admin bar icon URL from it at real test runtime, same reasoning as LOOPRESS_VERSION above.
if (!defined('LOOPRESS_PLUGIN_URL')) {
    define('LOOPRESS_PLUGIN_URL', 'https://site.test/wp-content/plugins/loopress/');
}
