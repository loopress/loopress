<?php
/**
 * Plugin Name: Loopress e2e fixture, sentry/sentry 4
 * Description: Another plugin reporting its errors with sentry/sentry 4 unprefixed, initialized after Loopress. The library comes from the site's composer.json pushed by loopress/e2e/autoload-isolation.spec.ts, the only user of this fixture.
 * Version: 1.0.0
 */

defined('ABSPATH') || exit;

$loopress_e2e_autoload = WP_CONTENT_DIR . '/loopress/vendor/autoload.php';
if (is_file($loopress_e2e_autoload)) {
    require_once $loopress_e2e_autoload;
}

// After Loopress' own init (plugins_loaded, priority 1). Nothing leaves the box: port 9 on localhost.
add_action('plugins_loaded', static function (): void {
    if (function_exists('Sentry\init')) {
        \Sentry\init(['dsn' => 'http://fixturekey@127.0.0.1:9/444']);
    }
}, 20);

// Which DSN each SDK's global hub holds: the unprefixed one this plugin uses, and Loopress' own.
add_action('rest_api_init', static function (): void {
    register_rest_route('loopress-e2e/v1', '/sentry-hubs', [
        'methods'             => 'GET',
        'permission_callback' => static fn(): bool => current_user_can('manage_options'),
        'callback'            => static function (): array {
            $dsn = static function (string $sdk): ?string {
                if (!class_exists($sdk)) {
                    return null;
                }
                // Sentry 4 (the other plugin's) has hubs, Sentry 5 (Loopress') reads the client straight from the SDK.
                $client = method_exists($sdk, 'getCurrentHub') ? $sdk::getCurrentHub()->getClient() : $sdk::getClient();
                $dsn    = $client === null ? null : $client->getOptions()->getDsn();

                return $dsn === null ? null : (string) $dsn;
            };

            return ['other' => $dsn('Sentry\SentrySdk'), 'loopress' => $dsn('LoopressVendor\Sentry\SentrySdk')];
        },
    ]);
});
