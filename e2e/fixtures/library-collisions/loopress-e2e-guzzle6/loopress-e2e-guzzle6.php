<?php
/**
 * Plugin Name: Loopress e2e fixture, Guzzle 6
 * Description: Another plugin bundling Guzzle 6 unprefixed, as a Composer-built plugin does. Only user: loopress/e2e/library-collisions.spec.ts.
 * Version: 1.0.0
 */

defined('ABSPATH') || exit;

// Registered once Loopress has loaded the site's libraries (plugins_loaded, priority 1) and
// prepended, the way Composer registers: this copy answers first for GuzzleHttp\.
add_action('plugins_loaded', static function (): void {
    if (!class_exists(\Composer\Autoload\ClassLoader::class)) {
        return;
    }

    $loader = new \Composer\Autoload\ClassLoader(__DIR__ . '/vendor');
    $loader->addPsr4('GuzzleHttp\\', __DIR__ . '/vendor/guzzlehttp/guzzle/src');
    $loader->register(true);
});
