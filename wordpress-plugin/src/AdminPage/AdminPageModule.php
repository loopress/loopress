<?php

declare(strict_types=1);

namespace Loopress\AdminPage;

use DateTimeZone;
use Loopress\Contract\Module;
use Loopress\Pushes\PushLog;
use Loopress\Shared\Narrow;
use WP_Admin_Bar;

final readonly class AdminPageModule implements Module
{
    /** @psalm-api built by the DI container */
    public function __construct(private PushLog $pushLog, private NotificationsController $notifications) {}

    public function boot(): void
    {
        add_action('admin_menu', [$this, 'addMenuPage']);
        add_action('rest_api_init', [$this->notifications, 'register_routes']);
        add_filter('loopress_notifications', [$this, 'addPhpNotification']);
        add_action('admin_enqueue_scripts', [$this, 'enqueueNotificationsBadge']);
        add_action('wp_enqueue_scripts', [$this, 'enqueueNotificationsBadge']);
        // Front end included in Full: the admin bar shows there too for logged-in admins.
        add_action('admin_bar_menu', [$this, 'addAdminBarNode'], 100);
        // The plugin's own row only: WordPress keys this filter by the plugin's basename.
        add_filter('plugin_action_links_' . LOOPRESS_PLUGIN_SLUG . '/loopress.php', [$this, 'addSettingsLink']);
        // Fires on every admin screen, unlike enqueueScripts below, because the menu
        // icon it styles sits in the sidebar that's present on every admin screen.
        add_action('admin_enqueue_scripts', [$this, 'enqueueMenuIconStyle']);
        add_action('admin_enqueue_scripts', [$this, 'enqueueScripts']);
    }

    // Same size as the filled badge, with a spinner until assets/notifications.js fills it: the room
    // is reserved by the server so the badge arriving later never shifts the menu (layout shift).
    private function badgePlaceholder(): string
    {
        return '<span class="loopress-badge is-loading" style="display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:18px;height:18px;margin-inline-start:6px;padding:0;border-radius:9px;background:#2271b1;color:#fff;font-size:11px;font-weight:600;line-height:18px;text-align:center"></span>';
    }

    /** @psalm-api a WordPress filter callback: WordPress reads the return value */
    public function addMenuPage(): void
    {
        add_menu_page(
            'Loopress',
            'Loopress' . $this->badgePlaceholder(),
            'manage_options',
            'loopress',
            [$this, 'renderPage'],
            LOOPRESS_PLUGIN_URL . 'assets/logo.svg',
            100
        );
    }

    /**
     * "Settings" first on the Plugins row, like most plugins with an admin page.
     *
     * @param array<array-key, string> $links
     * @return array<array-key, string>
     *
     * @psalm-api a WordPress filter callback: WordPress reads the return value
     */
    public function addSettingsLink(array $links): array
    {
        if (!current_user_can('manage_options')) {
            return $links;
        }

        return ['settings' => '<a href="' . esc_url(admin_url('admin.php?page=loopress')) . '">' . esc_html__('Settings', 'loopress') . '</a>'] + $links;
    }

    // The Loopress link in the top bar, with the site's Loopress state in its hover dropdown.
    // Loopress Light keeps it to wp-admin: on the front end it is noise for a configuration tool.
    public function addAdminBarNode(WP_Admin_Bar $bar): void
    {
        if (!current_user_can('manage_options')) {
            return;
        }

        // Loopress Full turns it on (loopress.php), Light leaves it off.
        if (!is_admin() && apply_filters('loopress_admin_bar_on_front_end', false) !== true) {
            return;
        }

        $bar->add_node([
            'id'    => 'loopress',
            'title' => '<img src="' . esc_url(LOOPRESS_PLUGIN_URL . 'assets/logo.svg') . '" alt="" style="width:16px;height:16px;margin-inline-end:6px" />Loopress' . $this->badgePlaceholder(),
            'href'  => admin_url('admin.php?page=loopress'),
        ]);

        $push = $this->pushLog->lastPush();
        $at   = $push === null ? false : strtotime((string) $push['at']);
        $at   = $at === false ? time() : $at;
        $info = [
            /* translators: %s: the plugin version, or "dev" in a source checkout. */
            'version'     => sprintf(__('Version: %s', 'loopress'), LOOPRESS_SOURCE_CHECKOUT ? 'dev' : LOOPRESS_VERSION),
            /* translators: %s: the WordPress environment type (production, staging...). */
            'environment' => sprintf(__('Environment: %s', 'loopress'), wp_get_environment_type()),
            'last-push'   => $push === null
                ? __('Last push: never', 'loopress')
                /* translators: 1: what was pushed (Menus, ACF...), 2: how long ago, e.g. "2 hours". */
                : sprintf(__('Last push: %1$s, %2$s ago', 'loopress'), (string) $push['label'], human_time_diff($at)),
        ];

        foreach ($info as $id => $text) {
            $bar->add_node(['parent' => 'loopress', 'id' => "loopress-{$id}", 'title' => esc_html($text)]);
        }
    }

    /**
     * @param list<array<string, string>> $items
     * @return list<array<string, string>>
     *
     * @psalm-api a WordPress filter callback: WordPress reads the return value
     */
    public function addPhpNotification(array $items): array
    {
        // Read at run time: Rector would fold PHP_VERSION against its own target version.
        $running = (string) phpversion();
        if ($this->announcesNextPhp() && version_compare($running, LOOPRESS_NEXT_MIN_PHP, '<')) {
            $items[] = [
                'id'     => 'php-upgrade',
                'status' => 'warning',
                /* translators: %s: a PHP version, e.g. 8.3. */
                'label'  => sprintf(__('Loopress will need PHP %s', 'loopress'), LOOPRESS_NEXT_MIN_PHP),
            ];
        }

        return $items;
    }

    // The next minimum PHP is announced from three months before its first release (October for a
    // January release), so sites below it have that long to move, and not before.
    private function announcesNextPhp(): bool
    {
        return current_datetime()->getTimestamp() >= self::timestamp(LOOPRESS_NEXT_MIN_PHP_FROM . ' UTC -3 months');
    }

    // One of the PHP calendar dates above, as a timestamp. 0 if it does not parse: never the
    // case for these constants, but strtotime() is typed int|false.
    private static function timestamp(string $date): int
    {
        return (int) strtotime($date);
    }

    // The bar shows on the front end only when the Full edition turns it on, same as the node itself.
    public function enqueueNotificationsBadge(): void
    {
        if (!current_user_can('manage_options')) {
            return;
        }
        if (!is_admin() && apply_filters('loopress_admin_bar_on_front_end', false) !== true) {
            return;
        }

        // The spinner of the badge while the count loads: keyframes can't be set inline.
        wp_register_style('loopress-badge', false, [], LOOPRESS_VERSION);
        wp_enqueue_style('loopress-badge');
        wp_add_inline_style(
            'loopress-badge',
            // Logo, text and badge on one centre line. Not flex in the sidebar: the name sits beside a floated icon and would get its padding twice.
            '#wp-admin-bar-loopress>.ab-item{display:flex!important;align-items:center}'
            . '#toplevel_page_loopress .wp-menu-name{white-space:nowrap}#toplevel_page_loopress .loopress-badge{vertical-align:middle}'
            . '#wpadminbar #wp-admin-bar-loopress .ab-sub-wrapper{min-width:420px!important}'
            . '.loopress-badge{flex:none}'
            . '.loopress-badge.is-loading{background:transparent!important}'
            . '.loopress-badge.is-loading::after{content:"";display:block;width:10px;height:10px;margin:4px 0;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;animation:loopress-spin .8s linear infinite}'
            . '@keyframes loopress-spin{to{transform:rotate(360deg)}}'
            . '@media (prefers-reduced-motion:reduce){.loopress-badge.is-loading::after{animation:none}}'
        );
        wp_enqueue_script('loopress-notifications', LOOPRESS_PLUGIN_URL . 'assets/notifications.js', [], LOOPRESS_VERSION, true);
        wp_add_inline_script(
            'loopress-notifications',
            'window.loopressNotifications = ' . (string) wp_json_encode([
                'url'   => get_rest_url(null, 'loopress/v1/notifications'),
                'nonce' => wp_create_nonce('wp_rest'),
                // The kinds a notification can have, as the dropdown titles them.
                'labels' => [
                    'error'   => __('Errors', 'loopress'),
                    'warning' => __('Warnings', 'loopress'),
                    'info'    => __('Questions', 'loopress'),
                    'copy'    => __('Click to copy', 'loopress'),
                ],
            ]) . ';',
            'before'
        );
    }

    public function enqueueMenuIconStyle(): void
    {
        wp_register_style('loopress-admin-icon', false, [], LOOPRESS_VERSION);
        wp_enqueue_style('loopress-admin-icon');
        wp_add_inline_style(
            'loopress-admin-icon',
            '#toplevel_page_loopress .wp-menu-image img { width: 26px; height: 100%; padding: 0; vertical-align: middle }'
        );
    }

    public function enqueueScripts(string $hook): void
    {
        if ($hook !== 'toplevel_page_loopress') {
            return;
        }

        $assetFile = LOOPRESS_PLUGIN_PATH . 'build/index.asset.php';
        /** @var array{dependencies: list<non-empty-string>, version: string} $asset generated by wp-scripts */
        $asset     = file_exists($assetFile)
            ? require_once $assetFile
            : ['dependencies' => [], 'version' => '1.0.0'];

        wp_enqueue_script(
            'loopress-admin',
            LOOPRESS_PLUGIN_URL . 'build/index.js',
            $asset['dependencies'],
            $asset['version'],
            true
        );
        // 'loopress' is the build's placeholder for the edition's own text domain, see
        // scripts/build-flavor.cjs: the bundle's __() calls use the same one.
        wp_set_script_translations('loopress-admin', 'loopress');

        wp_enqueue_style('wp-components');
        // #wpcontent's left padding is wp-admin core chrome, not ours to edit directly;
        // this page's own layout (Page component) already handles its own spacing.
        wp_add_inline_style('wp-components', '#wpcontent { padding-left: 0; }');

        $pluginData = get_file_data(LOOPRESS_PLUGIN_PATH . 'loopress.php', ['Version' => 'Version']);

        // Extended through this filter by optional feature modules, which report their
        // own health data (the Full edition's autoload status today) without this shared
        // code ever referencing them directly.
        $data = apply_filters('loopress_admin_data', [
            'apiUrl'        => get_rest_url(null, 'loopress/v1'),
            'nonce'         => wp_create_nonce('wp_rest'),
            'phpVersion'    => PHP_VERSION,
            // The next minimum PHP, shown on the page to a site still below it, once announced.
            'nextPhp'       => !$this->announcesNextPhp() ? null : [
                'version'     => LOOPRESS_NEXT_MIN_PHP,
                'from'        => wp_date(_x('F Y', 'month and year', 'loopress'), self::timestamp(LOOPRESS_NEXT_MIN_PHP_FROM . ' UTC'), new DateTimeZone('UTC')),
                'securityEnd' => wp_date(Narrow::string(get_option('date_format'), 'F j, Y'), self::timestamp(LOOPRESS_MIN_PHP_SECURITY_END . ' UTC'), new DateTimeZone('UTC')),
            ],
            'pluginVersion' => $pluginData['Version'] ?? '',
            'sourceCheckout' => LOOPRESS_SOURCE_CHECKOUT,
            'autoloadError' => null,
            'environment'   => wp_get_environment_type(),
            'restUrl'       => get_rest_url(),
            // The URL to give `lps project config`, shown pre-filled before the first push.
            'siteUrl'       => home_url(),
        ]);
        // Not wp_localize_script(): it casts every top-level scalar to a string, so `false`
        // reached the page as "" and every `=== false` check in the frontend missed it.
        wp_add_inline_script(
            'loopress-admin',
            'window.loopressData = ' . (string) wp_json_encode(Narrow::map($data)) . ';',
            'before'
        );
    }

    public function renderPage(): void
    {
        echo '<div id="loopress-admin-root"></div>';
    }
}
