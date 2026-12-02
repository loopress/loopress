<?php
/**
 * Plugin Name: Loopress e2e fixture, react/promise 2.11
 * Description: Another plugin using react/promise 2.11 unprefixed, loaded at include time, before Loopress loads. The library comes from the site's composer.json pushed by loopress/e2e/autoload-isolation.spec.ts, the only user of this fixture.
 * Version: 1.0.0
 */

defined('ABSPATH') || exit;

$loopress_e2e_autoload = WP_CONTENT_DIR . '/loopress/vendor/autoload.php';
if (is_file($loopress_e2e_autoload)) {
    require_once $loopress_e2e_autoload;
    // Loads React\Promise\PromiseInterface 2.x (then() with an $onProgress argument), which
    // Composer's own react/promise 3 classes cannot implement.
    \React\Promise\resolve(true);
}
