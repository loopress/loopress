<?php

use Symfony\Component\Filesystem\Filesystem;

if (!defined('WP_UNINSTALL_PLUGIN')) {
    exit;
}

// Site reports (src/SiteReport/): the console token, the twice-daily and hourly events. Literal names,
// the autoloader is not loaded yet and these need nothing from it.
$loopress_clear_site_report = static function (): void {
    delete_option('loopress_site_token');
    delete_option('loopress_site_token_url');
    delete_option('loopress_site_connection');
    wp_clear_scheduled_hook('loopress_site_report');
    delete_option('loopress_error_report_hour');
    delete_option('loopress_error_report_problem');
    delete_option('loopress_error_report_gaps');
    delete_option('loopress_error_report_format');
    wp_clear_scheduled_hook('loopress_error_report');

    // Snapshots (src/Snapshots/): the table holds replaced option values, nothing of it survives.
    global $wpdb;
    if (isset($wpdb)) {
        $wpdb->query("DROP TABLE IF EXISTS {$wpdb->prefix}loopress_snapshots"); // phpcs:ignore WordPress.DB.DirectDatabaseQuery, WordPress.DB.PreparedSQL.InterpolatedNotPrepared, PluginCheck.Security.DirectDB.UnescapedDBParameter -- a fixed table name from $wpdb->prefix, dropped once on uninstall, no user input
        delete_option('loopress_snapshots_db_version');
        delete_option('loopress_snapshots_missing');
    }
};

$loopress_clear_hook_crons = static function (): void {
    $loopress_scheduled = get_option('loopress_hooks_scheduled_crons', []);
    foreach (is_array($loopress_scheduled) ? $loopress_scheduled : [] as $loopress_hooks) {
        foreach (is_array($loopress_hooks) ? $loopress_hooks : [] as $loopress_hook) {
            if (is_string($loopress_hook)) {
                wp_clear_scheduled_hook($loopress_hook);
            }
        }
    }

    delete_option('loopress_hooks_scheduled_crons');
    // src/TempAdmin/: hourly, it would stay scheduled forever with nothing left to run it.
    wp_clear_scheduled_hook('loopress_sweep_temp_admins');
};

// Request profiling (src/Logs/): its settings, its log files go with wp-content/loopress/ below.
$loopress_clear_profiling = static function (): void {
    foreach (['loopress_profile_threshold', 'loopress_profile_sample_rate', 'loopress_profile_automatic_rate', 'loopress_profile_debug_until'] as $loopress_option) {
        delete_option($loopress_option);
    }
    // Says they exist (src/Shared/AutoloadedOptions.php): without it, a new install creates them again.
    delete_option('loopress_autoloaded_options');
};

if (is_multisite()) {
    // Every site of the network keeps its own token and cron event.
    foreach (get_sites(['fields' => 'ids', 'number' => 0]) as $loopress_blog_id) {
        switch_to_blog((int) $loopress_blog_id);
        $loopress_clear_site_report();
        $loopress_clear_hook_crons();
        $loopress_clear_profiling();
        restore_current_blog();
    }
} else {
    $loopress_clear_site_report();
    $loopress_clear_hook_crons();
    $loopress_clear_profiling();
}

$autoload = __DIR__ . '/vendor/autoload.php';

// A dev checkout symlinked straight into wp-content/plugins/ without `composer install` has no
// vendor/ yet. The cleanup below is already best-effort, so skip it rather than fatal.
if (!file_exists($autoload)) {
    return;
}

require_once $autoload;

// Removes everything under wp-content/loopress/: api/ and hooks/ files, the built apps/,
// the Composer environment (composer.json, composer.lock, vendor/), lib/, and any caches.
// Deliberately a clean slate: nothing Loopress ever wrote should survive uninstalling it. A site that wants to keep its Composer dependencies or built
// apps should pull them out before removing the plugin.
$loopress_dir = WP_CONTENT_DIR . '/loopress/';

if (is_dir($loopress_dir)) {
    (new Filesystem())->remove($loopress_dir);
}
