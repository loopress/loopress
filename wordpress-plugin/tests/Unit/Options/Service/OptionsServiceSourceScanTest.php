<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Options\Service;

use Brain\Monkey\Functions;
use Loopress\Options\Service\OptionOwnerGuesser;
use Loopress\Options\Service\OptionsService;
use Loopress\Tests\Stubs\FakeOptionsWpdb;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

// Exercises listOptionNames() end to end against a real (throwaway) filesystem
// tree: scanActivePluginSourceForOptions()/phpFilesIn() are private, and the whole point of this
// feature is real file traversal, so a fake wpdb isn't enough here the way it is for
// OptionsServiceTest. Mirrors ApiDirectoryTest's WP_PLUGIN_DIR-via-a-throwaway-tmp-dir convention.
class OptionsServiceSourceScanTest extends BrainMonkeyTestCase
{
    private OptionsService $service;
    private FakeOptionsWpdb $wpdb;
    private string $tmpDir;

    protected function setUp(): void
    {
        parent::setUp();

        $this->service = new OptionsService(new OptionOwnerGuesser());
        $this->wpdb    = new FakeOptionsWpdb();
        $GLOBALS['wpdb'] = $this->wpdb;

        $this->tmpDir = sys_get_temp_dir() . '/loopress-options-scan-test-' . uniqid();
        mkdir($this->tmpDir, 0755, true);
        if (!defined('WP_PLUGIN_DIR')) {
            define('WP_PLUGIN_DIR', $this->tmpDir);
        }
    }

    protected function tearDown(): void
    {
        $entries = glob(WP_PLUGIN_DIR . '/*');
        foreach ($entries === false ? [] : $entries as $entry) {
            is_dir($entry) ? $this->rrmdir($entry) : unlink($entry);
        }

        $this->rrmdir($this->tmpDir);
        unset($GLOBALS['wpdb']);
        parent::tearDown();
    }

    public function test_finds_an_option_referenced_as_a_quoted_string_in_an_active_plugin(): void
    {
        $this->scaffoldPlugin('seo-by-rank-math', 'class-rank-math.php', "<?php\nget_option( 'rank-math-options-titles' );\n");
        Functions\when('get_option')->justReturn(['seo-by-rank-math/rank-math.php']);
        $this->wpdb->rows = ['rank-math-options-titles' => 'auto'];

        $result = $this->service->listOptionNames();

        $this->assertSame('seo-by-rank-math', $result[0]['guess']);
        $this->assertTrue($result[0]['confirmed']);
    }

    // Regression coverage: a raw substring match ('mail' inside 'email_settings') would be a
    // false positive; only a quoted PHP string literal counts as real evidence of usage.
    public function test_does_not_match_a_name_that_only_appears_as_part_of_a_longer_word(): void
    {
        $this->scaffoldPlugin('some-plugin', 'file.php', "<?php\nget_option( 'mail_settings_extended' );\n");
        Functions\when('get_option')->justReturn(['some-plugin/some-plugin.php']);
        $this->wpdb->rows = ['mail' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertNull($result[0]['guess']);
    }

    // The single-pass extraction must see a name even when quotes of the other kind, or adjacent
    // literals sharing a quote, surround it: "it's" must not shift the pairing of later quotes.
    public function test_finds_names_next_to_other_quoted_literals(): void
    {
        $this->scaffoldPlugin('some-plugin', 'file.php', "<?php\n\$a = \"it's\" . get_option(\"double_quoted\") . 'x'.'single_quoted';\n");
        Functions\when('get_option')->justReturn(['some-plugin/some-plugin.php']);
        $this->wpdb->rows = ['double_quoted' => 'yes', 'single_quoted' => 'yes', 's' => 'yes'];

        $result = array_column($this->service->listOptionNames(), 'guess', 'name');

        $this->assertSame('some-plugin', $result['double_quoted']);
        $this->assertSame('some-plugin', $result['single_quoted']);
        // Same as the former str_contains("'s'") test: "it's" . ... 'x' holds no 's' literal.
        $this->assertNull($result['s']);
    }

    // ── dynamic names ────────────────────────────────────────────────────────

    public function test_guesses_a_name_built_from_a_sprintf_template(): void
    {
        // A slug unrelated to the name, so only the template can attribute it.
        $this->scaffoldPlugin('notice-manager', 'notices.php', "<?php\n\$n = sprintf( 'shop_notice_%1\$s_dismissed', \$id );\n");
        Functions\when('get_option')->justReturn(['notice-manager/notice-manager.php']);
        $this->wpdb->rows = ['shop_notice_stripe-core_dismissed' => 'yes', 'shop_other' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('notice-manager', $result['shop_notice_stripe-core_dismissed']['guess']);
        $this->assertFalse($result['shop_notice_stripe-core_dismissed']['confirmed']);
        $this->assertNull($result['shop_other']['guess']);
    }

    public function test_guesses_a_name_built_by_concatenation_or_interpolation_and_leaves_it_unconfirmed(): void
    {
        $this->scaffoldPlugin('stats-tool', 'a.php', "<?php\nreturn 'statistics_acquisition_' . md5( \$x );\n");
        $this->scaffoldPlugin('other-tool', 'b.php', "<?php\nget_option( \"counter_{\$this->name}_version\" );\n");
        Functions\when('get_option')->justReturn(['stats-tool/stats-tool.php', 'other-tool/other-tool.php']);
        $this->wpdb->rows = ['statistics_acquisition_c47eef4f' => 'yes', 'counter_orders_version' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('stats-tool', $result['statistics_acquisition_c47eef4f']['guess']);
        $this->assertFalse($result['statistics_acquisition_c47eef4f']['confirmed']);
        $this->assertSame('other-tool', $result['counter_orders_version']['guess']);
    }

    // A dot can separate a name's parts too: 'cache.' . $group . '.' . $id ("cache.conf.ttl").
    public function test_guesses_a_dot_separated_name_built_by_concatenation(): void
    {
        $this->scaffoldPlugin('speed-tool', 'a.php', "<?php\nreturn 'fastcache.' . \$group . '.' . \$id;\n");
        Functions\when('get_option')->justReturn(['speed-tool/speed-tool.php']);
        $this->wpdb->rows = ['fastcache.conf.ttl' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertSame('speed-tool', $result[0]['guess']);
        $this->assertFalse($result[0]['confirmed']);
    }

    // A hook pushed by Loopress writes its own options: wp-content/loopress/ is scanned like a plugin.
    public function test_finds_an_option_referenced_in_wp_content_loopress(): void
    {
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }
        $hooks = WP_CONTENT_DIR . '/loopress/hooks';
        $created = !is_dir(WP_CONTENT_DIR . '/loopress');
        if (!is_dir($hooks)) {
            mkdir($hooks, 0755, true);
        }
        file_put_contents($hooks . '/games.php', "<?php\nupdate_option( 'site_games_rules', 2 );\n");
        Functions\when('get_option')->justReturn([]);
        $this->wpdb->rows = ['site_games_rules' => 'yes'];

        try {
            $result = $this->service->listOptionNames();
        } finally {
            unlink($hooks . '/games.php');
            if ($created) {
                $this->rrmdir(WP_CONTENT_DIR . '/loopress');
            }
        }

        $this->assertSame('wp-content/loopress', $result[0]['guess']);
        $this->assertTrue($result[0]['confirmed']);
    }

    // Loopress writes its profile log and its compiled container in there too. The log grows to a few
    // MB on any site with traffic, and reading it ran the listing out of memory.
    public function test_never_reads_the_files_loopress_generates_in_wp_content_loopress(): void
    {
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }
        $loopress = WP_CONTENT_DIR . '/loopress';
        $created  = !is_dir($loopress);
        $files    = [
            $loopress . '/logs/profile-scan-test.php'        => 'logged_name',
            $loopress . '/container-cache/scan-test.php'     => 'compiled_name',
            // Only the folders Loopress writes: the site's own code may use the same names.
            $loopress . '/hooks/logs/scan-test.php'          => 'hooked_name',
            WP_PLUGIN_DIR . '/log-viewer/logs/scan-test.php' => 'viewer_name',
        ];
        foreach ($files as $file => $name) {
            if (!is_dir(dirname($file))) {
                mkdir(dirname($file), 0755, true);
            }
            file_put_contents($file, "<?php\nget_option( '{$name}' );\n");
        }
        Functions\when('get_option')->justReturn([]);
        $this->wpdb->rows = array_fill_keys(array_values($files), 'yes');

        try {
            $guesses = array_column($this->service->listOptionNames(), 'guess', 'name');
        } finally {
            array_map(unlink(...), array_keys($files));
            if ($created) {
                $this->rrmdir($loopress);
            }
        }

        $this->assertSame([
            'compiled_name' => null,
            'hooked_name'   => 'wp-content/loopress',
            'logged_name'   => null,
            'viewer_name'   => 'log-viewer',
        ], $guesses);
    }

    // A deactivated plugin leaves its options behind: they still get its name.
    public function test_attributes_an_option_to_an_inactive_plugin(): void
    {
        $this->scaffoldPlugin('old-forms', 'old-forms.php', "<?php\n/*\nPlugin Name: Old Forms\n*/\nget_option( 'legacy_forms_settings' );\nget_option( 'old_forms_' . \$key );\n");
        Functions\when('get_option')->justReturn([]);
        Functions\when('get_file_data')->alias(
            static fn(string $file): array => ['Name' => str_contains((string) file_get_contents($file), 'Plugin Name: Old Forms') ? 'Old Forms' : ''],
        );
        $this->wpdb->rows = ['legacy_forms_settings' => 'yes', 'old_forms_version' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('old-forms', $result['legacy_forms_settings']['guess']);
        $this->assertTrue($result['legacy_forms_settings']['confirmed']);
        $this->assertSame('Old Forms', $result['legacy_forms_settings']['pluginName']);
        $this->assertSame('old-forms', $result['old_forms_version']['guess']);
    }

    // An inactive plugin naming the same option (an importer, an old copy) does not make an
    // active plugin's option ambiguous.
    public function test_an_active_plugin_wins_over_an_inactive_one(): void
    {
        $this->scaffoldPlugin('seo-new', 'a.php', "<?php\nget_option( 'meta_titles' );\n");
        $this->scaffoldPlugin('seo-importer', 'b.php', "<?php\nget_option( 'meta_titles' );\n");
        Functions\when('get_option')->justReturn(['seo-new/seo-new.php']);
        $this->wpdb->rows = ['meta_titles' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertSame('seo-new', $result[0]['guess']);
    }

    // Two plugins each holding one name of a prefix that is neither's (a deleted plugin's
    // options, read by a logger and written by an installer): neither is shown as the owner.
    public function test_drops_scan_hits_on_a_prefix_no_plugin_clearly_owns(): void
    {
        $this->scaffoldPlugin('activity-log', 'a.php', "<?php\nget_option( 'forms_settings' );\n");
        $this->scaffoldPlugin('mail-tool', 'b.php', "<?php\nupdate_option( 'forms_installation_source', 'mail' );\n");
        Functions\when('get_option')->justReturn(['activity-log/activity-log.php', 'mail-tool/mail-tool.php']);
        $this->wpdb->rows = ['forms_settings' => 'yes', 'forms_installation_source' => 'yes', 'forms_version' => 'yes'];

        foreach ($this->service->listOptionNames() as $option) {
            $this->assertNull($option['guess'], $option['name']);
            $this->assertFalse($option['confirmed'], $option['name']);
        }
    }

    // "easy-digital-downloads" yields the folder prefix "easy_", which also fits another
    // plugin's easy_fancybox_date: with no option of that group in its code, the prefix is
    // dropped and the scan decides. One option of the group in its code keeps the whole group.
    public function test_a_folder_prefix_needs_an_option_of_its_group_in_the_plugins_code(): void
    {
        $this->scaffoldPlugin('easy-digital-downloads', 'edd.php', "<?php\nget_option( 'edd_settings' );\n");
        $this->scaffoldPlugin('easy-fancybox', 'fancybox.php', "<?php\nget_option( 'easy_fancybox_date' );\n");
        $this->scaffoldPlugin('shop', 'shop.php', "<?php\nget_option( 'shop_settings' );\n");
        Functions\when('get_option')->justReturn(['easy-digital-downloads/edd.php', 'shop/shop.php']);
        Functions\when('get_file_data')->justReturn(['Name' => '']);
        $this->wpdb->rows = ['easy_fancybox_date' => 'yes', 'shop_settings' => 'yes', 'shop_cart_version' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('easy-fancybox', $result['easy_fancybox_date']['guess']);
        $this->assertTrue($result['shop_settings']['confirmed']);
        $this->assertSame('shop', $result['shop_cart_version']['guess']);
        $this->assertFalse($result['shop_cart_version']['confirmed']);
    }

    public function test_a_numeric_hole_only_fits_a_number(): void
    {
        $this->scaffoldPlugin('fields', 'a.php', "<?php\n\$k = sprintf( 'sites_%d', \$id );\n\$b = \"blogs_\$blog_id\";\n");
        Functions\when('get_option')->justReturn(['fields/fields.php']);
        $this->wpdb->rows = ['sites_12' => 'yes', 'sites_reviews' => 'yes', 'blogs_7' => 'yes', 'blogs_reviews' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('fields', $result['sites_12']['guess']);
        $this->assertNull($result['sites_reviews']['guess']);
        // A variable named as an ID is a number too.
        $this->assertSame('fields', $result['blogs_7']['guess']);
        $this->assertNull($result['blogs_reviews']['guess']);
    }

    // An unreadable plugin folder is skipped: the listing never fails for an optional guess.
    public function test_skips_an_unreadable_plugin_folder(): void
    {
        $this->scaffoldPlugin('locked', 'a.php', "<?php\nget_option( 'locked_settings' );\n");
        $this->scaffoldPlugin('open', 'b.php', "<?php\nget_option( 'open_settings' );\n");
        chmod(WP_PLUGIN_DIR . '/locked', 0000);
        Functions\when('get_option')->justReturn([]);
        Functions\when('get_file_data')->justReturn(['Name' => '']);
        $this->wpdb->rows = ['open_settings' => 'yes', 'other_value' => 'yes'];

        try {
            $result = array_column($this->service->listOptionNames(), null, 'name');
        } finally {
            // Owner only: enough for tearDown() to delete it.
            chmod(WP_PLUGIN_DIR . '/locked', 0700);
        }

        $this->assertSame('open', $result['open_settings']['guess']);
    }

    // A template's own guesses never teach a prefix it would not fit itself.
    public function test_a_template_fit_does_not_teach_a_prefix(): void
    {
        $this->scaffoldPlugin('fields', 'a.php', "<?php\n\$k = sprintf( 'sites_%d', \$id );\n\$b = 'blogs.' . \$blog_id;\n");
        Functions\when('get_option')->justReturn(['fields/fields.php']);
        $this->wpdb->rows = [
            'sites_12' => 'yes', 'sites_13' => 'yes', 'sites_14' => 'yes', 'sites_reviews' => 'yes',
            'blogs.3' => 'yes', 'blogs.reviews' => 'yes',
        ];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('fields', $result['sites_12']['guess']);
        $this->assertNull($result['sites_reviews']['guess']);
        // A concatenated ID variable is a number too.
        $this->assertSame('fields', $result['blogs.3']['guess']);
        $this->assertNull($result['blogs.reviews']['guess']);
    }

    // An active plugin naming an option outranks an inactive plugin's folder name; an active
    // plugin's folder name stands against another active plugin merely naming it.
    public function test_an_active_literal_outranks_an_inactive_folder_guess(): void
    {
        $this->scaffoldPlugin('legacy-forms', 'a.php', "<?php\nget_option( 'legacy_forms_version' );\n");
        $this->scaffoldPlugin('new-forms', 'b.php', "<?php\nget_option( 'legacy_forms_settings' );\n");
        $this->scaffoldPlugin('shop', 'c.php', "<?php\nget_option( 'shop_settings' );\n");
        $this->scaffoldPlugin('logger', 'd.php', "<?php\nget_option( 'shop_settings' );\n");
        Functions\when('get_option')->justReturn(['new-forms/new-forms.php', 'shop/shop.php', 'logger/logger.php']);
        Functions\when('get_file_data')->justReturn(['Name' => '']);
        $this->wpdb->rows = ['legacy_forms_settings' => 'yes', 'legacy_forms_version' => 'yes', 'shop_settings' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('new-forms', $result['legacy_forms_settings']['guess']);
        $this->assertSame('legacy-forms', $result['legacy_forms_version']['guess']);
        $this->assertSame('shop', $result['shop_settings']['guess']);
    }

    public function test_ignores_templates_that_are_not_option_names(): void
    {
        $this->scaffoldPlugin('some-plugin', 'file.php', "<?php\nprintf( 'Hello %s, welcome', \$n );\n\$k = '%s_version';\n");
        Functions\when('get_option')->justReturn(['some-plugin/some-plugin.php']);
        $this->wpdb->rows = ['Hello there, welcome' => 'yes', 'orders_version' => 'yes'];

        foreach ($this->service->listOptionNames() as $option) {
            $this->assertNull($option['guess'], $option['name']);
        }
    }

    // Found live: ACF's 'widget_' . $id claimed every core widget, Loopress' 'theme_mods_' . $theme
    // both theme_mods_* options. Core writes these families; reading them is not owning them.
    public function test_a_template_never_claims_a_core_name_family(): void
    {
        $this->scaffoldPlugin('some-plugin', 'file.php', "<?php\nget_option( 'widget_' . \$id );\nget_option( 'theme_mods_' . \$t );\n");
        Functions\when('get_option')->justReturn(['some-plugin/some-plugin.php']);
        $this->wpdb->rows = ['widget_archives' => 'yes', 'theme_mods_twentytwentyfive' => 'yes'];

        foreach ($this->service->listOptionNames() as $option) {
            $this->assertNull($option['guess'], $option['name']);
        }
    }

    public function test_a_name_found_literally_elsewhere_beats_a_template(): void
    {
        $this->scaffoldPlugin('plugin-a', 'file.php', "<?php\nget_option( 'thing_settings_main' );\n");
        $this->scaffoldPlugin('plugin-b', 'file.php', "<?php\nget_option( 'thing_settings_' . \$x );\n");
        Functions\when('get_option')->justReturn(['plugin-a/plugin-a.php', 'plugin-b/plugin-b.php']);
        $this->wpdb->rows = ['thing_settings_main' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertSame('plugin-a', $result[0]['guess']);
        $this->assertTrue($result[0]['confirmed']);
    }

    public function test_learns_a_plugins_prefix_from_its_attributed_options(): void
    {
        Functions\when('get_option')->justReturn(['shop/shop.php']);
        $this->wpdb->rows = [
            'shop_a' => 'yes', 'shop_b' => 'yes', 'shop_c' => 'yes',
            'wpdb_shop_orders_version' => 'yes', 'reviews_engine_wp_shop_posts' => 'yes',
            'widget_shop_cart' => 'yes', 'widget_archives' => 'yes',
            'theme_mods_storefront-shop' => 'yes',
        ];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('shop', $result['wpdb_shop_orders_version']['guess']);
        $this->assertFalse($result['wpdb_shop_orders_version']['confirmed']);
        // Past the second segment, "shop" is part of someone else's name (a table prefix).
        $this->assertNull($result['reviews_engine_wp_shop_posts']['guess']);
        // widget_shop_cart is matched on its "shop" segment, but "widget" is never learned (a
        // core prefix) even with widget_shop_cart attributed, so widget_archives stays blank.
        $this->assertSame('shop', $result['widget_shop_cart']['guess']);
        $this->assertNull($result['widget_archives']['guess']);
        // A theme's name, never a plugin prefix, even when it holds one.
        $this->assertNull($result['theme_mods_storefront-shop']['guess']);
    }

    // An add-on shares its parent's prefix ("shop_recurring_*" next to "shop_*"): the plugin
    // holding three quarters of the prefix's options still owns it, an even split owns nothing.
    public function test_learns_a_prefix_held_by_three_quarters_of_its_options(): void
    {
        Functions\when('get_option')->justReturn(['shop/shop.php', 'shop-recurring/shop-recurring.php']);
        $this->wpdb->rows = [
            'shop_a' => 'yes', 'shop_b' => 'yes', 'shop_c' => 'yes', 'shop_recurring_version' => 'yes',
            'wpdb_shop_orders_version' => 'yes',
        ];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('shop-recurring', $result['shop_recurring_version']['guess']);
        $this->assertSame('shop', $result['wpdb_shop_orders_version']['guess']);
    }

    public function test_does_not_learn_a_prefix_shared_without_a_clear_owner(): void
    {
        Functions\when('get_option')->justReturn(['shop/shop.php', 'shop-recurring/shop-recurring.php']);
        $this->wpdb->rows = [
            'shop_a' => 'yes', 'shop_b' => 'yes', 'shop_c' => 'yes',
            'shop_recurring_a' => 'yes', 'shop_recurring_b' => 'yes',
            'wpdb_shop_orders_version' => 'yes',
        ];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertNull($result['wpdb_shop_orders_version']['guess']);
    }

    public function test_a_learned_prefix_never_resolves_a_name_found_in_several_plugins(): void
    {
        $this->scaffoldPlugin('alpha', 'file.php', "<?php\nget_option( 'acme_a' ); get_option( 'acme_b' ); get_option( 'acme_c' ); get_option( 'acme_shared' );\n");
        $this->scaffoldPlugin('beta', 'file.php', "<?php\nget_option( 'acme_shared' );\n");
        Functions\when('get_option')->justReturn(['alpha/alpha.php', 'beta/beta.php']);
        $this->wpdb->rows = ['acme_a' => 'yes', 'acme_b' => 'yes', 'acme_c' => 'yes', 'acme_shared' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertSame('alpha', $result['acme_a']['guess']);
        $this->assertNull($result['acme_shared']['guess']);
    }

    // option_name holds 191 characters, so up to 764 bytes: a multibyte name past the quoted
    // runs' 191-byte bound must still be found literally.
    public function test_finds_a_multibyte_name_longer_than_191_bytes(): void
    {
        $name = str_repeat('é', 100); // 200 bytes
        $this->scaffoldPlugin('some-plugin', 'file.php', "<?php\nget_option( '{$name}' );\n");
        Functions\when('get_option')->justReturn(['some-plugin/some-plugin.php']);
        $this->wpdb->rows = [$name => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertSame('some-plugin', $result[0]['guess']);
        $this->assertTrue($result[0]['confirmed']);
    }

    public function test_does_not_learn_a_prefix_with_too_few_options(): void
    {
        Functions\when('get_option')->justReturn(['shop/shop.php']);
        $this->wpdb->rows = ['shop_a' => 'yes', 'shop_b' => 'yes', 'wpdb_shop_orders_version' => 'yes'];

        $result = array_column($this->service->listOptionNames(), null, 'name');

        $this->assertNull($result['wpdb_shop_orders_version']['guess']);
    }

    public function test_skips_vendor_test_and_language_directories(): void
    {
        $this->scaffoldPlugin('some-plugin', 'vendor/lib/autoload.php', "<?php\nget_option( 'buried_option' );\n");
        Functions\when('get_option')->justReturn(['some-plugin/some-plugin.php']);
        $this->wpdb->rows = ['buried_option' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertNull($result[0]['guess']);
    }

    // Regression coverage: this is the false-attribution failure mode found live against a real
    // site (a code-quality linter's own rules reference a long list of core/other plugins' option
    // names). Ambiguous evidence must stay honest ("don't know"), never pick one candidate.
    public function test_leaves_guess_null_when_the_name_is_found_in_more_than_one_plugin(): void
    {
        $this->scaffoldPlugin('plugin-a', 'file.php', "<?php\nget_option( 'shared_option_name' );\n");
        $this->scaffoldPlugin('plugin-b', 'file.php', "<?php\nget_option( 'shared_option_name' );\n");
        Functions\when('get_option')->justReturn(['plugin-a/plugin-a.php', 'plugin-b/plugin-b.php']);
        $this->wpdb->rows = ['shared_option_name' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertNull($result[0]['guess']);
    }

    // Regression coverage: scanning must never override a name already resolved by the (cheaper)
    // naming heuristic, even when the filesystem holds evidence that would otherwise "win" as an
    // unambiguous single match, one prior test's whole point (see OptionsServiceTest) was that
    // this scan should only run for names the cheap heuristic left unresolved.
    public function test_never_rescans_a_name_the_naming_heuristic_already_resolved(): void
    {
        $this->scaffoldPlugin('unrelated-plugin', 'file.php', "<?php\nget_option( 'my_plugin_setting' );\n");
        Functions\when('get_option')->justReturn(['my-plugin/my-plugin.php', 'unrelated-plugin/unrelated-plugin.php']);
        $this->wpdb->rows = ['my_plugin_setting' => 'yes'];

        $result = $this->service->listOptionNames();

        // Resolved by the my-plugin/ slug prefix, not by the (single, otherwise "winning") match
        // planted in unrelated-plugin/'s source.
        $this->assertSame('my-plugin', $result[0]['guess']);
    }

    // ── pluginName ───────────────────────────────────────────────────────────

    public function test_attaches_the_guessed_plugins_declared_name(): void
    {
        $this->scaffoldPlugin('my-plugin', 'my-plugin.php', "<?php\n/**\n * Plugin Name: My Cool Plugin\n */\nget_option( 'my_plugin_setting' );\n");
        Functions\when('get_option')->justReturn(['my-plugin/my-plugin.php']);
        $this->wpdb->rows = ['my_plugin_setting' => 'yes']; // guessed via the my-plugin/ slug prefix
        // Regression coverage (found live): the real WP header label is "Plugin Name", not "Name"
        // ('Name' is only the array key get_file_data() returns it under); passing 'Name' as the
        // search regex itself silently matches nothing on a real plugin file.
        Functions\expect('get_file_data')
            ->once()
            ->with(\Mockery::any(), ['Name' => 'Plugin Name'])
            ->andReturn(['Name' => 'My Cool Plugin']);

        $result = $this->service->listOptionNames();

        $this->assertSame('my-plugin', $result[0]['guess']);
        $this->assertSame('My Cool Plugin', $result[0]['pluginName']);
    }

    public function test_leaves_plugin_name_null_when_there_is_no_guess(): void
    {
        Functions\when('get_option')->justReturn([]);
        $this->wpdb->rows = ['totally_unguessable_name' => 'yes'];

        $result = $this->service->listOptionNames();

        $this->assertNull($result[0]['guess']);
        $this->assertNull($result[0]['pluginName']);
    }

    // A plugin that was active when the guess was made but has since been deactivated (or its
    // main file otherwise unreadable) must not fail the whole list, just leave the label blank.
    public function test_leaves_plugin_name_null_when_the_guessed_plugins_main_file_is_missing(): void
    {
        Functions\when('get_option')->justReturn(['my-plugin/my-plugin.php']);
        $this->wpdb->rows = ['my_plugin_setting' => 'yes'];
        // No file scaffolded at all for my-plugin/my-plugin.php.

        $result = $this->service->listOptionNames();

        $this->assertSame('my-plugin', $result[0]['guess']);
        $this->assertNull($result[0]['pluginName']);
    }

    // ── who owns what, case by case ──────────────────────────────────────────

    /**
     * @param array<string, string> $sources plugin slug => PHP code, or slug/file => PHP code
     * @param list<string> $active slugs of the active plugins
     * @param list<string> $names
     * @return array<string, string|null> option name => guess
     */
    private function guesses(array $sources, array $active, array $names): array
    {
        foreach ($sources as $target => $code) {
            [$slug, $file] = explode('/', $target, 2) + [1 => 'code.php'];
            $this->scaffoldPlugin($slug, $file, "<?php\n{$code}\n");
        }
        Functions\when('get_option')->justReturn(array_map(
            static fn(string $slug): string => str_contains($slug, '.') ? $slug : "{$slug}/{$slug}.php",
            $active,
        ));
        Functions\when('get_file_data')->justReturn(['Name' => '']);
        $this->wpdb->rows = array_fill_keys($names, 'yes');

        $guesses = array_column($this->service->listOptionNames(), 'guess', 'name');

        // The listing is sorted by name: back in the order the test wrote them.
        return array_map(static fn(string $name): ?string => $guesses[$name], array_combine($names, $names));
    }

    public function test_a_prefix_is_learned_whatever_its_case(): void
    {
        $guesses = $this->guesses(
            ['tienda' => "get_option('Zorg_a'); get_option('zorg_b'); get_option('ZORG_c');"],
            ['tienda'],
            ['Zorg_a', 'zorg_b', 'ZORG_c', 'wpdb_ZORG_orders', 'a_b_zorg_orders', 'zorg'],
        );

        $this->assertSame('tienda', $guesses['wpdb_ZORG_orders']);
        $this->assertSame('tienda', $guesses['zorg']);
        $this->assertNull($guesses['a_b_zorg_orders'], 'past the second segment the name is someone else\'s');
    }

    public function test_the_first_segment_wins_when_two_prefixes_are_learned(): void
    {
        $guesses = $this->guesses(
            [
                'tienda'  => "get_option('zorg_a'); get_option('zorg_b'); get_option('zorg_c');",
                'reviews' => "get_option('abc_a'); get_option('abc_b'); get_option('abc_c');",
            ],
            ['tienda', 'reviews'],
            ['zorg_a', 'zorg_b', 'zorg_c', 'abc_a', 'abc_b', 'abc_c', 'abc-zorg_x', 'zorg-abc_x'],
        );

        $this->assertSame('reviews', $guesses['abc-zorg_x']);
        $this->assertSame('tienda', $guesses['zorg-abc_x']);
    }

    public function test_the_owner_of_a_prefix_is_the_plugin_holding_most_of_it_whatever_the_order(): void
    {
        $guesses = $this->guesses(
            ['addon' => "get_option('zorg_a');", 'main' => "get_option('zorg_b'); get_option('zorg_c'); get_option('zorg_d');"],
            ['addon', 'main'],
            ['zorg_a', 'zorg_b', 'zorg_c', 'zorg_d', 'wpdb_zorg_x'],
        );

        $this->assertSame('addon', $guesses['zorg_a']);
        $this->assertSame('main', $guesses['wpdb_zorg_x']);
    }

    public function test_a_prefix_core_uses_is_never_learned(): void
    {
        $code = '';
        $mine = [];
        foreach (['blog', 'user', 'wplang'] as $core) {
            foreach (['x1', 'x2', 'x3'] as $suffix) {
                $mine[] = "{$core}_{$suffix}";
                $code  .= "get_option('{$core}_{$suffix}');";
            }
        }
        $others  = ['blog_other', 'user_other', 'wplang_other'];
        $guesses = $this->guesses(['tienda' => $code], ['tienda'], [...$mine, ...$others]);

        foreach ($mine as $name) {
            $this->assertSame('tienda', $guesses[$name], $name);
        }
        foreach ($others as $name) {
            $this->assertNull($guesses[$name], $name);
        }
    }

    public function test_names_that_only_fit_a_template_never_teach_a_prefix_however_many(): void
    {
        $fits    = ['sites_1', 'sites_2', 'sites_3', 'sites_4', 'sites_5'];
        $guesses = $this->guesses(['fields' => "sprintf('sites_%d', \$id);"], ['fields'], [...$fits, 'sites_reviews']);

        foreach ($fits as $name) {
            $this->assertSame('fields', $guesses[$name], $name);
        }
        $this->assertNull($guesses['sites_reviews']);
    }

    /** @return array<string, array{array<string, string>, array<string, string|null>}> */
    public static function contestedProvider(): array
    {
        return [
            'three quarters is a clear owner' => [
                ['one' => "get_option('zorg_a'); get_option('zorg_b'); get_option('zorg_c');", 'two' => "get_option('zorg_d');"],
                ['zorg_a' => 'one', 'zorg_b' => 'one', 'zorg_c' => 'one', 'zorg_d' => 'two'],
            ],
            'two thirds is not' => [
                ['one' => "get_option('zorg_a'); get_option('zorg_b');", 'two' => "get_option('zorg_c');"],
                ['zorg_a' => null, 'zorg_b' => null, 'zorg_c' => null],
            ],
            'a three letter prefix, whatever its case' => [
                ['one' => "get_option('abc_a');", 'two' => "get_option('ABC_b');"],
                ['abc_a' => null, 'ABC_b' => null],
            ],
            'two letters are nobody\'s prefix' => [
                ['one' => "get_option('fs_a');", 'two' => "get_option('fs_b');"],
                ['fs_a' => 'one', 'fs_b' => 'two'],
            ],
        ];
    }

    /**
     * @param array<string, string> $sources
     * @param array<string, string|null> $expected
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('contestedProvider')]
    public function test_a_prefix_split_between_plugins_is_left_unattributed(array $sources, array $expected): void
    {
        $this->assertSame($expected, $this->guesses($sources, array_keys($sources), array_keys($expected)));
    }

    // zorg-x and zorg-y are dropped as contested: the "zorg" prefix learned from the plugin's own
    // options must not bring them back.
    public function test_a_contested_name_is_not_resolved_by_a_learned_prefix(): void
    {
        $guesses = $this->guesses(
            [
                'zorg' => "get_option('zorg_a');",
                'one'  => "get_option('zorg-x');",
                'two'  => "get_option('zorg-y');",
            ],
            ['zorg', 'one', 'two'],
            ['zorg_a', 'zorg_b', 'zorg_c', 'zorg_d', 'zorg_e', 'zorg_f', 'zorg_g', 'zorg-x', 'zorg-y', 'zorg-z'],
        );

        $this->assertSame('zorg', $guesses['zorg-z'], 'the prefix is learned');
        $this->assertNull($guesses['zorg-x']);
        $this->assertNull($guesses['zorg-y']);
    }

    public function test_a_folder_prefix_without_evidence_leaves_the_name_to_the_plugin_that_holds_it(): void
    {
        $guesses = $this->guesses(
            [
                'easy-digital-downloads' => "get_option('edd_settings');",
                'lightbox-tool'          => "get_option('easy_box_date');",
                'crate'                  => "\$k = 'crate_item_' . \$slug;",
            ],
            ['easy-digital-downloads', 'lightbox-tool', 'crate'],
            ['a_first_unrelated', 'easy_box_date', 'crate_item_blue', 'crate_other'],
        );

        $this->assertSame([
            'a_first_unrelated' => null,
            'easy_box_date'     => 'lightbox-tool',
            'crate_item_blue'   => 'crate',
            'crate_other'       => 'crate', // the template of its group is evidence enough
        ], $guesses);
    }

    public function test_the_scan_reads_every_file_of_every_plugin(): void
    {
        $guesses = $this->guesses(
            [
                'tool/a.php'      => "get_option('zeta_one'); \$a = 'alpha_' . \$x; \$b = 'gamma_' . \$x;",
                'tool/inc/b.php'  => "get_option('beta_two'); \$c = \"delta_{\$x}_end\"; \$d = \"kappa_{\$x}_end\";",
                'tool/notes.txt'  => "get_option('omega_three');",
            ],
            ['hello.php', 'deleted-plugin', 'tool'],
            ['zeta_one', 'beta_two', 'alpha_1', 'gamma_1', 'delta_1_end', 'kappa_1_end', 'omega_three', 'deleted_plugin_x'],
        );

        $this->assertSame([
            'zeta_one'         => 'tool',
            'beta_two'         => 'tool',
            'alpha_1'          => 'tool',
            'gamma_1'          => 'tool',
            'delta_1_end'      => 'tool',
            'kappa_1_end'      => 'tool',
            'omega_three'      => null, // only PHP is code
            'deleted_plugin_x' => 'deleted-plugin', // its folder is gone, its name is all there is
        ], $guesses);
    }

    public function test_a_name_holding_a_quote_is_found_as_written(): void
    {
        $guesses = $this->guesses(['tool' => "get_option(\"it's_here\");"], ['tool'], ["it's_here", "it's_not", '_']);

        $this->assertSame(["it's_here" => 'tool', "it's_not" => null, '_' => null], $guesses);
    }

    // [code, option name, whether the template fits it]
    /** @return array<string, array{string, string, bool}> */
    public static function templateProvider(): array
    {
        return [
            'concatenation, 5 characters is enough' => ["\$k = 'shop_' . \$x;", 'shop_blue', true],
            'sprintf, 5 characters is enough'       => ["sprintf('shop_%s', \$x);", 'shop_blue', true],
            'concatenation, 4 are not'              => ["\$k = 'sho_' . \$x;", 'sho_blue', false],
            'a dot is a dot, concatenated'          => ["\$k = 'fast.cache_' . \$x;", 'fastXcache_blue', false],
            'a dot is a dot, formatted'             => ["sprintf('fast.cache_%s', \$x);", 'fastXcache_blue', false],
            'an object ID is a number'              => ['$k = "entry_{$post->ID}";', 'entry_blue', false],
            'an object ID fits a number'            => ['$k = "entry_{$post->ID}";', 'entry_12', true],
            'a name that only starts like an ID'    => ['$k = "entry_$id_slug";', 'entry_blue', true],
        ];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('templateProvider')]
    public function test_which_names_a_template_fits(string $code, string $name, bool $fits): void
    {
        $this->assertSame([$name => $fits ? 'tool' : null], $this->guesses(['tool' => $code], ['tool'], [$name]));
    }

    public function test_a_folder_name_is_a_prefix_only_up_to_its_separator(): void
    {
        $guesses = $this->guesses([], ['shop-tool'], ['shoppers', 'shop_blue']);

        $this->assertSame(['shoppers' => null, 'shop_blue' => 'shop-tool'], $guesses);
    }

    public function test_every_guessed_plugin_gets_its_own_name(): void
    {
        $this->scaffoldPlugin('one', 'one.php', "<?php\n");
        $this->scaffoldPlugin('two', 'two.php', "<?php\n");
        Functions\when('get_option')->justReturn(['one/one.php', 'two/two.php']);
        Functions\when('get_file_data')->alias(static fn(string $file): array => ['Name' => 'Plugin ' . basename($file, '.php')]);
        $this->wpdb->rows = ['one_a' => 'yes', 'one_b' => 'yes', 'two_a' => 'yes'];
        // Their own code names them, so the folder guess stands.
        file_put_contents(WP_PLUGIN_DIR . '/one/one.php', "get_option('one_a');", FILE_APPEND);
        file_put_contents(WP_PLUGIN_DIR . '/two/two.php', "get_option('two_a');", FILE_APPEND);

        $this->assertSame(
            ['one_a' => 'Plugin one', 'one_b' => 'Plugin one', 'two_a' => 'Plugin two'],
            array_column($this->service->listOptionNames(), 'pluginName', 'name'),
        );
    }

    // Only wp-content/loopress/ is the site's own code pushed by Loopress, and its tests/ or
    // node_modules/ hold no option of the site.
    public function test_only_the_pushed_code_of_wp_content_is_scanned(): void
    {
        if (!defined('WP_CONTENT_DIR')) {
            define('WP_CONTENT_DIR', $this->tmpDir);
        }
        $loopress = WP_CONTENT_DIR . '/loopress';
        $created  = !is_dir($loopress);
        $files    = [
            WP_CONTENT_DIR . '/scan-stray.php'           => 'stray_name',
            $loopress . '/hooks/scan-mine.php'           => 'pushed_name',
            $loopress . '/node_modules/x/scan-dep.php'   => 'dependency_name',
            $loopress . '/tests/scan-fixture.php'        => 'fixture_name',
        ];
        foreach ($files as $file => $name) {
            if (!is_dir(dirname($file))) {
                mkdir(dirname($file), 0755, true);
            }
            file_put_contents($file, "<?php\nget_option( '{$name}' );\n");
        }

        try {
            // An inactive plugin naming the same option does not stand against the site's own code.
            $guesses = $this->guesses(['old-copy' => "get_option('pushed_name');"], [], array_values($files));
        } finally {
            array_map(unlink(...), array_keys($files));
            if ($created) {
                $this->rrmdir($loopress);
            }
        }

        $this->assertSame([
            'stray_name'      => null,
            'pushed_name'     => 'wp-content/loopress',
            'dependency_name' => null,
            'fixture_name'    => null,
        ], $guesses);
    }

    private function scaffoldPlugin(string $slug, string $relativeFile, string $content): void
    {
        $path = WP_PLUGIN_DIR . '/' . $slug . '/' . $relativeFile;
        if (!is_dir(dirname($path))) {
            mkdir(dirname($path), 0755, true);
        }
        file_put_contents($path, $content);
    }

    private function rrmdir(string $dir): void
    {
        if (!is_dir($dir)) {
            return;
        }

        $items = scandir($dir);
        foreach ($items === false ? [] : $items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }

            $path = $dir . '/' . $item;
            is_dir($path) ? $this->rrmdir($path) : unlink($path);
        }

        rmdir($dir);
    }
}
