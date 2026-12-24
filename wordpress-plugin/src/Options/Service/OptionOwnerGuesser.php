<?php

declare(strict_types=1);

namespace Loopress\Options\Service;

// Guesses which plugin owns each option of wp_options, for `lps option list`: WordPress records
// no owner, so the answer comes from core's own option names, installed plugins' slugs and their
// PHP source, and the site's own code under wp-content/loopress/. A guess is a hint shown to the
// developer, never used to decide a read or a write.
final class OptionOwnerGuesser
{
    // Every option name WordPress core itself creates on install, extracted verbatim from
    // wp-admin/includes/schema.php's populate_options() (verified against a real 6.9 install,
    // not reconstructed from memory) plus 'initial_db_version' (added just after that array, on
    // non-multisite installs). A name in this list is core with certainty; a name absent from it
    // is simply "not one of these", not proven to be a plugin's, so this stays a strict allowlist
    // rather than growing with guesses.
    private const array CORE_DEFAULT_OPTION_NAMES = [
        'active_plugins', 'admin_email', 'admin_email_lifespan', 'auto_plugin_theme_update_emails', 'auto_update_core_dev', 'auto_update_core_major',
        'auto_update_core_minor', 'avatar_default', 'avatar_rating', 'blog_charset', 'blog_public', 'blogdescription',
        'blogname', 'category_base', 'close_comments_days_old', 'close_comments_for_old_posts', 'comment_max_links', 'comment_moderation',
        'comment_order', 'comment_previously_approved', 'comment_registration', 'comments_notify', 'comments_per_page', 'date_format',
        'db_version', 'default_category', 'default_comment_status', 'default_comments_page', 'default_email_category', 'default_link_category',
        'default_ping_status', 'default_pingback_flag', 'default_post_format', 'default_role', 'disallowed_keys', 'finished_splitting_shared_terms',
        'gmt_offset', 'hack_file', 'home', 'html_type', 'image_default_align', 'image_default_link_type',
        'image_default_size', 'initial_db_version', 'large_size_h', 'large_size_w', 'link_manager_enabled', 'links_updated_date_format',
        'mailserver_login', 'mailserver_pass', 'mailserver_port', 'mailserver_url', 'medium_large_size_h', 'medium_large_size_w',
        'medium_size_h', 'medium_size_w', 'moderation_keys', 'moderation_notify', 'page_comments', 'page_for_posts',
        'page_on_front', 'permalink_structure', 'ping_sites', 'posts_per_page', 'posts_per_rss', 'recently_edited',
        'require_name_email', 'rewrite_rules', 'rss_use_excerpt', 'show_avatars', 'show_comments_cookies_opt_in', 'show_on_front',
        'site_icon', 'siteurl', 'start_of_week', 'sticky_posts', 'stylesheet', 'tag_base',
        'template', 'thread_comments', 'thread_comments_depth', 'thumbnail_crop', 'thumbnail_size_h', 'thumbnail_size_w',
        'time_format', 'timezone_string', 'uninstall_plugins', 'upload_path', 'upload_url_path', 'uploads_use_yearmonth_folders',
        'use_balanceTags', 'use_smilies', 'use_trackback', 'users_can_register', 'widget_categories', 'widget_rss',
        'widget_text', 'wp_attachment_pages_enabled', 'wp_force_deactivated_plugins', 'wp_notes_notify', 'wp_page_for_privacy_policy',
    ];

    // A second, separately verified batch: real WordPress core options that populate_options()
    // does not create at install time (they're written later, by other core code paths), each
    // confirmed by grepping a real install's wp-admin/wp-includes for an add_option()/
    // update_option()/get_option() call on that literal name (not reconstructed from memory).
    // Added specifically because source-scanning (below) was misattributing several of these to
    // "Plugin Check" (a WordPress.org code-quality linter): its own rules reference a long list
    // of core option names to check other plugins don't misuse them, which makes it, and tools
    // like it, a predictable source of false attribution for exactly this class of name.
    private const array OTHER_KNOWN_CORE_OPTION_NAMES = [
        '_wp_suggested_policy_text_has_changed', 'can_compress_scripts', 'cron', 'finished_updating_comment_type', 'recently_activated', 'recovery_keys',
        'sidebars_widgets', 'site_logo', 'user_count', 'widget_block', 'wp_calendar_block_has_published_posts',
        'wp_random_base', 'wp_user_roles', 'WPLANG',
    ];

    // Scans installed plugins' own PHP source (see scanPluginSourceForOptions()/phpFilesIn())
    // for every option the (much cheaper) naming guess left unresolved, to find new guesses:
    // every installed plugin's tree, once (about 1.3s for 981 options on a real site).
    // `confirmed` is set for a scan hit (real code evidence), never for a naming-only match: a naming guess with no code
    // evidence for it stays honestly uncertain rather than being upgraded on weaker grounds.
    /**
     * @param list<array<mixed>> $rows wp_options rows (option_name, autoload)
     * @return array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}>
     */
    public function annotate(array $rows): array
    {
        $pluginPrefixes = $this->pluginPrefixes();
        /** @var array<string, string> $namingPrefixes option name => the folder prefix it matched */
        $namingPrefixes = [];

        $options = array_map(/** @return array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null} */ function (array $row) use ($pluginPrefixes, &$namingPrefixes): array {
            $name     = $row['option_name'] ?? null;
            $name     = is_string($name) ? $name : '';
            $autoload = $row['autoload'] ?? null;
            $core = in_array($name, self::CORE_DEFAULT_OPTION_NAMES, true)
                || in_array($name, self::OTHER_KNOWN_CORE_OPTION_NAMES, true);
            // Never guessed for a name already confirmed core: pointless, and a plugin slug
            // could coincidentally prefix-match one, muddying an otherwise certain answer.
            $prefix = $core ? null : $this->namingPrefix($name, $pluginPrefixes);
            if ($prefix !== null) {
                $namingPrefixes[$name] = $prefix;
            }

            return [
                'name'       => $name,
                'autoload'   => is_string($autoload) ? $autoload : '',
                'core'       => $core,
                'guess'      => $prefix === null ? null : $pluginPrefixes[$prefix],
                'confirmed'  => false,
                'pluginName' => null,
            ];
        }, $rows);

        return $this->attachPluginNames($this->applySourceScan($options, $namingPrefixes));
    }

    /**
     * Translates a guessed slug ("insert-headers-and-footers") into the plugin's declared,
     * human-readable Name header ("WPCode"): a plain header read on the one guessed plugin's
     * main file, not a source scan, so it stays cheap regardless of how many options are listed.
     * Only ever looked up for slugs actually guessed above, never every active plugin.
     *
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @return array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}>
     */
    private function attachPluginNames(array $options): array
    {
        $guessedSlugs = array_values(array_unique(array_filter(array_map(
            static fn(array $option): ?string => $option['guess'],
            $options,
        ), static fn(?string $slug): bool => $slug !== null && $slug !== '')));

        $names = $this->pluginDisplayNames($guessedSlugs);

        return array_map(static function (array $option) use ($names): array {
            if ($option['guess'] !== null) {
                $option['pluginName'] = $names[$option['guess']] ?? null;
            }

            return $option;
        }, $options);
    }

    /**
     * @param array<int, string> $slugs
     * @return array<string, string> plugin slug => declared plugin Name (a slug missing its own
     *         header, or no longer installed, is simply absent from the result, decoration only)
     */
    private function pluginDisplayNames(array $slugs): array
    {
        if ($slugs === [] || !defined('WP_PLUGIN_DIR')) {
            return [];
        }

        $entries = $this->activePluginEntries();

        $names = [];
        foreach ($slugs as $slug) {
            foreach ($this->mainFileCandidates($slug, $entries) as $path) {
                // get_file_data() reads just the declared header fields (a small prefix of the
                // file), the same lightweight mechanism this plugin's own loopress.php uses for its
                // own Version header, not a full parse or execution of the plugin's code. The header
                // label really is "Plugin Name:" (WP core's own get_plugin_data() searches for the
                // same 'Plugin Name' string, "Name" alone never matches).
                $name = is_file($path) ? get_file_data($path, ['Name' => 'Plugin Name'])['Name'] ?? '' : '';
                if ($name !== '') {
                    $names[$slug] = $name;
                    break;
                }
            }
        }

        return $names;
    }

    // An inactive plugin has no active_plugins entry: its main file is the top-level PHP file
    // carrying the header, as WordPress itself finds it.
    /**
     * @param array<string, string> $activeEntries
     * @return list<string>
     */
    private function mainFileCandidates(string $slug, array $activeEntries): array
    {
        if (!defined('WP_PLUGIN_DIR')) {
            return [];
        }
        if (isset($activeEntries[$slug])) {
            return [WP_PLUGIN_DIR . '/' . $activeEntries[$slug]];
        }

        $files = glob(WP_PLUGIN_DIR . '/' . $slug . '/*.php');

        return $files === false ? [] : $files;
    }

    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, string> $namingPrefixes option name => the folder prefix it matched
     * @return array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}>
     */
    private function applySourceScan(array $options, array $namingPrefixes): array
    {
        // Every name but core's, the ones guessed by folder name too: their scan hits are what
        // tells a real folder prefix from a coincidence (see keptNamingGuesses()).
        $nonCore = array_values(array_map(
            static fn(array $option): string => $option['name'],
            array_filter($options, static fn(array $option): bool => !$option['core']),
        ));

        ['exact' => $exactHits, 'dynamic' => $dynamicHits] = $this->scanPluginSourceForOptions($nonCore);
        $kept = $this->keptNamingGuesses($options, $namingPrefixes, $exactHits, $dynamicHits);

        // A name an active plugin's code holds is that plugin's business: an inactive one also
        // holding it (an old copy, an importer from a rival) only counts when no active one does.
        $active      = $this->activePluginEntries() + [self::LOOPRESS_SOURCE => ''];
        $exactHits   = $this->preferActive($exactHits, $active);
        $dynamicHits = $this->preferActive($dynamicHits, $active);

        $kept    = $this->outrankedGuessesRemoved($options, $kept, $exactHits, $active);
        $options = array_map(static function (array $option) use ($kept, $exactHits, $dynamicHits): array {
            if (!isset($kept[$option['name']])) {
                return self::withScanGuess($option, $exactHits, $dynamicHits);
            }
            // The plugin's own code names it too: confirmed.
            $option['confirmed'] = in_array($option['guess'], $exactHits[$option['name']] ?? [], true);

            return $option;
        }, $options);
        $unresolved = array_values(array_diff($nonCore, array_keys($kept)));

        $scanGuesses = array_column($options, 'guess', 'name');
        $options     = $this->dropContestedScanHits($options, array_flip($unresolved));

        return $this->applyLearnedPrefixes(
            $options,
            $this->ambiguousNames($options, $scanGuesses, $exactHits, $dynamicHits),
            $this->templateOnlyNames($options, array_flip($unresolved)),
        );
    }

    // An inactive plugin's folder name loses to an active plugin naming the option. An active
    // one's does not: a logger reading wpforms_settings is not WPForms.
    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, true> $kept
     * @param array<string, list<string>> $exactHits active sources first (see preferActive())
     * @param array<string, string> $active
     * @return array<string, true>
     */
    private function outrankedGuessesRemoved(array $options, array $kept, array $exactHits, array $active): array
    {
        foreach ($options as $option) {
            $exact = $exactHits[$option['name']] ?? [];
            if (
                isset($kept[$option['name']]) && !isset($active[(string) $option['guess']])
                && $exact !== [] && isset($active[$exact[0]])
            ) {
                unset($kept[$option['name']]);
            }
        }

        return $kept;
    }

    /**
     * @param array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null} $option
     * @param array<string, list<string>> $exactHits
     * @param array<string, list<string>> $dynamicHits
     * @return array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}
     */
    private static function withScanGuess(array $option, array $exactHits, array $dynamicHits): array
    {
        $option['guess'] = null;
        $exact           = $exactHits[$option['name']] ?? [];
        // Found in more than one plugin's code (a linter/scanner referencing a name it checks
        // for, without owning it, is the common real cause): honestly "don't know" beats picking
        // one of several candidates or listing all of them as if equally likely.
        if (count($exact) === 1) {
            $option['guess']     = $exact[0];
            // A real scan hit, not just a naming pattern: confirmed outright.
            $option['confirmed'] = true;
        } elseif ($exact === [] && !self::isCoreDynamicName($option['name'])) {
            $dynamic = $dynamicHits[$option['name']] ?? [];
            // Only a template the name fits ('prefix_%s', 'prefix_' . $x): code evidence, but
            // weaker than the literal name, so it stays a guess.
            if (count($dynamic) === 1) {
                $option['guess'] = $dynamic[0];
            }
        }

        return $option;
    }

    // A template's own guesses never teach a prefix: 'site_%d' fitting site_12, site_13 and
    // site_14 must not then claim site_reviews, which the template itself rejected.
    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, int> $scanned
     * @return array<string, true>
     */
    private function templateOnlyNames(array $options, array $scanned): array
    {
        $templateOnly = [];
        foreach ($options as $option) {
            if ($option['guess'] !== null && !$option['confirmed'] && isset($scanned[$option['name']])) {
                $templateOnly[$option['name']] = true;
            }
        }

        return $templateOnly;
    }

    // A folder name is only a hint: "easy-digital-downloads" yields "easy_", which fits Easy
    // FancyBox's easy_fancybox_date as well. A folder prefix is kept when the plugin's own code
    // holds at least one of the options it groups, literally or by template; otherwise the whole
    // group is left to the source scan. A plugin whose folder can't be read keeps its guesses:
    // no code means no evidence either way.
    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, string> $namingPrefixes
     * @param array<string, list<string>> $exactHits
     * @param array<string, list<string>> $dynamicHits
     * @return array<string, true> names whose folder-name guess stands
     */
    private function keptNamingGuesses(array $options, array $namingPrefixes, array $exactHits, array $dynamicHits): array
    {
        $evidenced = [];
        foreach ($options as $option) {
            $name   = $option['name'];
            $prefix = $namingPrefixes[$name] ?? null;
            $slug   = $option['guess'];
            if ($prefix === null || $slug === null) {
                continue;
            }
            $evidenced[$prefix] ??= !$this->pluginDirReadable($slug);
            if (in_array($slug, [...$exactHits[$name] ?? [], ...$dynamicHits[$name] ?? []], true)) {
                $evidenced[$prefix] = true;
            }
        }

        $kept = [];
        foreach ($namingPrefixes as $name => $prefix) {
            if ($evidenced[$prefix] ?? false) {
                $kept[$name] = true;
            }
        }

        return $kept;
    }

    private function pluginDirReadable(string $slug): bool
    {
        return defined('WP_PLUGIN_DIR') && is_dir(WP_PLUGIN_DIR . '/' . $slug);
    }

    // A name found in several plugins, literally or by template, is known to be ambiguous: a
    // learned prefix must not then pick one of them anyway. Nor one dropped as contested.
    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, string|null> $scanGuesses name => guess before the contested drop
     * @param array<string, list<string>> $exactHits
     * @param array<string, list<string>> $dynamicHits
     * @return array<string, true>
     */
    private function ambiguousNames(array $options, array $scanGuesses, array $exactHits, array $dynamicHits): array
    {
        $ambiguous = [];
        foreach ($options as $option) {
            if ($option['guess'] === null && ($scanGuesses[$option['name']] ?? null) !== null) {
                $ambiguous[$option['name']] = true;
            }
        }
        foreach ([$exactHits, $dynamicHits] as $hits) {
            foreach ($hits as $name => $slugs) {
                if (count($slugs) > 1) {
                    $ambiguous[$name] = true;
                }
            }
        }

        return $ambiguous;
    }

    // Holding a name is not owning it: WP Activity Log reads wpforms_settings to log it, WP Mail
    // SMTP writes wpforms_installation_source when it installs WPForms. When the options sharing a
    // first segment are found in several plugins' code with no clear owner (three quarters, as
    // for a learned prefix), the prefix belongs to someone else, often a plugin since deleted:
    // those scan hits are dropped rather than shown as that someone's.
    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, int> $scanned names the source scan looked for
     * @return array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}>
     */
    private function dropContestedScanHits(array $options, array $scanned): array
    {
        /** @var array<string, array<string, int>> $counts segment => plugin slug => options */
        $counts = [];
        foreach ($options as $option) {
            if ($option['guess'] !== null && isset($scanned[$option['name']])) {
                $first = strtolower($this->segmentsOf($option['name'])[0]);
                $counts[$first][$option['guess']] = ($counts[$first][$option['guess']] ?? 0) + 1;
            }
        }

        // Below 3 characters ("wp", "fs") a segment is no one's prefix, so it can't be contested.
        $contested = array_filter(
            $counts,
            static fn(array $owners, string $segment): bool => strlen($segment) >= 3
                && count($owners) > 1 && max($owners) * 4 < array_sum($owners) * 3,
            ARRAY_FILTER_USE_BOTH,
        );

        return array_map(function (array $option) use ($scanned, $contested): array {
            if (isset($scanned[$option['name']], $contested[strtolower($this->segmentsOf($option['name'])[0])])) {
                $option['guess']     = null;
                $option['confirmed'] = false;
            }

            return $option;
        }, $options);
    }

    /**
     * @param array<string, list<string>> $hits option name => sources holding it
     * @param array<string, string> $active
     * @return array<string, list<string>>
     */
    private function preferActive(array $hits, array $active): array
    {
        return array_map(static function (array $sources) use ($active): array {
            $activeOnes = array_values(array_filter($sources, static fn(string $slug): bool => isset($active[$slug])));

            return $activeOnes === [] ? $sources : $activeOnes;
        }, $hits);
    }

    // Names assembled entirely at run time leave no template in the source either (EDD's
    // BerlinDB tables store "wpdb_edd_<table>_version", built by implode()). What is left is
    // the prefix itself: once at least MIN_LEARNED_PREFIX_OPTIONS options starting with
    // "edd_" are attributed to one plugin, and at least three quarters of all those attributed
    // (its add-ons share the prefix: "edd_recurring_*" is edd-recurring's), "edd" is that
    // plugin's, and a name still unresolved holding "edd" as its first or second _/- separated
    // segment is guessed to be its too. A segment that starts a core option name ("widget",
    // "theme"...) is never learned: plugins add widget_* options of their own, and core writes
    // widget_* for everyone.
    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, true> $ambiguous names left unattributed on purpose
     * @param array<string, true> $templateOnly names attributed only by a template fit
     * @return array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}>
     */
    private function applyLearnedPrefixes(array $options, array $ambiguous, array $templateOnly): array
    {
        $learned = $this->learnedPrefixes($options, $templateOnly);

        return array_map(function (array $option) use ($learned, $ambiguous): array {
            // What follows theme_mods_ is a theme's name, never a plugin's prefix
            // ("theme_mods_twentytwentyfive-loopress" is not loopress-full's).
            if (
                $option['core'] || $option['guess'] !== null || isset($ambiguous[$option['name']])
                || str_starts_with($option['name'], 'theme_mods_')
            ) {
                return $option;
            }

            // A plugin's prefix opens the name, at most after one qualifier ("wpdb_edd_*"); further
            // in, it is someone else's data ("glsr_engine_wp_nft_posts" is a table name).
            foreach (array_slice($this->segmentsOf($option['name']), 0, 2) as $segment) {
                $owner = $learned[strtolower($segment)] ?? null;
                if ($owner !== null) {
                    $option['guess'] = $owner;
                    break;
                }
            }

            return $option;
        }, $options);
    }

    /**
     * @param array<int, array{name: string, autoload: string, core: bool, guess: string|null, confirmed: bool, pluginName: string|null}> $options
     * @param array<string, true> $templateOnly names attributed only by a template fit
     * @return array<string, string> lowercased first segment => the one plugin slug owning it
     */
    private function learnedPrefixes(array $options, array $templateOnly): array
    {
        $coreSegments = [];
        foreach ([...self::CORE_DEFAULT_OPTION_NAMES, ...self::OTHER_KNOWN_CORE_OPTION_NAMES] as $coreName) {
            $coreSegments[strtolower($this->segmentsOf($coreName)[0])] = true;
        }

        /** @var array<string, array<string, int>> $counts segment => plugin slug => options */
        $counts = [];
        foreach ($options as $option) {
            if ($option['guess'] !== null && !isset($templateOnly[$option['name']])) {
                $first = strtolower($this->segmentsOf($option['name'])[0]);
                $counts[$first][$option['guess']] = ($counts[$first][$option['guess']] ?? 0) + 1;
            }
        }

        $learned = [];
        foreach ($counts as $segment => $owners) {
            arsort($owners);
            $top = (int) current($owners);
            if (
                $top >= self::MIN_LEARNED_PREFIX_OPTIONS && $top * 4 >= array_sum($owners) * 3
                && strlen((string) $segment) >= 3 && !isset($coreSegments[$segment])
            ) {
                $learned[(string) $segment] = (string) key($owners);
            }
        }

        return $learned;
    }

    /** @return non-empty-list<string> */
    private function segmentsOf(string $name): array
    {
        $segments = preg_split('/[_-]+/', ltrim($name, '_'), -1, PREG_SPLIT_NO_EMPTY);

        return $segments === false || $segments === [] ? [''] : $segments;
    }

    // Name families core writes itself, one per widget type or theme: a plugin holding
    // 'widget_' . $id or 'theme_mods_' . $theme (to read them) fits every one of them without
    // owning any (found live: ACF claimed all 14 core widgets, Loopress both theme_mods_*).
    private const array CORE_DYNAMIC_PREFIXES = ['widget_', 'theme_mods_'];

    private static function isCoreDynamicName(string $name): bool
    {
        foreach (self::CORE_DYNAMIC_PREFIXES as $prefix) {
            if (str_starts_with($name, $prefix)) {
                return true;
            }
        }

        return false;
    }

    private const int MIN_LEARNED_PREFIX_OPTIONS = 3;

    // A template's fixed start must be at least this long ('edds_notice_', 'schema-'): a
    // template opening on a placeholder, or on a couple of letters, would fit any name.
    private const int MIN_TEMPLATE_PREFIX_LENGTH = 5;

    // The guess for an option found in wp-content/loopress/: a path, so it never collides with a
    // plugin slug (those hold no slash).
    private const string LOOPRESS_SOURCE = 'wp-content/loopress';

    /**
     * One pass per plugin file (not per option name): each file is read once, then tested
     * against every still-unresolved option name in memory, rather than re-reading every file
     * once per name. Matches a quoted PHP string literal ('name' or "name"), not a raw substring,
     * to avoid a false hit from an unrelated word merely containing the option name.
     *
     * Reports every plugin whose source matched, not just one: a plugin checking
     * `if (get_option('wpseo_titles'))` to detect Yoast, without being Yoast, is a real, common
     * pattern this can't distinguish from real ownership on its own, so listOptionNames() (the
     * only caller) treats more than one hit as ambiguous and shows neither, rather than picking
     * one arbitrarily.
     *
     * @param array<int, string> $unresolvedNames
     * @return array{exact: array<string, list<string>>, dynamic: array<string, list<string>>}
     *         option name => plugin slugs whose source references it literally (exact) or holds
     *         a template it fits (dynamic)
     */
    private function scanPluginSourceForOptions(array $unresolvedNames): array
    {
        $hits = ['exact' => [], 'dynamic' => []];
        if ($unresolvedNames === []) {
            return $hits;
        }

        $dirs = [];
        if (defined('WP_PLUGIN_DIR')) {
            foreach (array_keys($this->installedPluginEntries()) as $slug) {
                $dirs[$slug] = WP_PLUGIN_DIR . '/' . $slug;
            }
        }
        // The site's own code that Loopress pushes (hooks, apps, api, lib) writes options too.
        if (defined('WP_CONTENT_DIR')) {
            $dirs[self::LOOPRESS_SOURCE] = WP_CONTENT_DIR . '/loopress';
        }

        foreach ($dirs as $slug => $dir) {
            if (!is_dir($dir)) {
                continue;
            }

            foreach ($this->namesReferencedIn($dir, $unresolvedNames) as $kind => $names) {
                foreach ($names as $name) {
                    $hits[$kind][$name][] = $slug;
                }
            }
        }

        return $hits;
    }

    /**
     * @param array<int, string> $names
     * @return array{exact: list<string>, dynamic: list<string>} the names some PHP file under
     *         $pluginDir references literally, and those (not referenced literally) fitting a
     *         name template found there
     */
    private function namesReferencedIn(string $pluginDir, array $names): array
    {
        // One pass over each file, not one per name: every quoted run is pulled out once and
        // looked up in a hash set (measured live: ~1.65s down to a fraction for 129 names over
        // 37MB of plugin source). A name holding a quote or a line break can't be one of those
        // runs, nor one over the runs' 191-byte bound (option_name holds 191 characters, up to 4
        // bytes each), so the rare such name keeps the per-name substring search.
        $wanted = [];
        $odd    = [];
        foreach ($names as $name) {
            if (strlen($name) <= 191 && strpbrk($name, "'\"\r\n") === false) {
                $wanted[$name] = true;
            } else {
                $odd[] = $name;
            }
        }

        $found     = [];
        $templates = [];
        foreach ($this->phpFilesIn($pluginDir) as $file) {
            $content = file_get_contents($file); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- a local file under wp-content/, read outside wp-admin where WP_Filesystem is not set up
            if ($content !== false) {
                [$fileFound, $fileTemplates] = $this->evidenceIn($content, $wanted, $odd);
                $found     += $fileFound;
                $templates += $fileTemplates;
            }
        }

        return [
            'exact'   => array_values($found),
            'dynamic' => $this->namesFittingTemplates(array_diff($names, $found), array_keys($templates)),
        ];
    }

    /**
     * @param array<string, true> $wanted quote-free names, looked up by key
     * @param list<string> $odd names holding a quote or a line break, or over 191 bytes
     * @return array{array<string, string>, array<non-empty-string, true>} names referenced
     *         literally (name => name), and the name templates found (regex => true)
     */
    private function evidenceIn(string $content, array $wanted, array $odd): array
    {
        $found     = [];
        $templates = [];
        foreach ($this->quotedRunsIn($content) as [$quote, $run]) {
            if (isset($wanted[$run])) {
                $found[$run] = $run;
                continue;
            }

            $regex = $this->templateRegex($run, $quote === '"');
            if ($regex !== null) {
                $templates[$regex] = true;
            }
        }

        foreach ($this->concatenatedTemplatesIn($content) as $regex) {
            $templates[$regex] = true;
        }

        foreach ($odd as $name) {
            if (str_contains($content, "'{$name}'") || str_contains($content, "\"{$name}\"")) {
                $found[$name] = $name;
            }
        }

        return [$found, $templates];
    }

    // 'slimstat_acquisition_' . md5(...) or 'litespeed.' . $name: a literal ending on a
    // separator (_, - or .), then a concatenation, is the start of a name finished at run time.
    /** @return list<non-empty-string> */
    private function concatenatedTemplatesIn(string $content): array
    {
        $count = preg_match_all('/([\'"])([\w\-:.]+[_\-.])\1\s*\.(?!\d)\s*(\$\w+(?:->\w+|\[[^\]]*\])*)?/', $content, $matches);
        if ($count === false || $count === 0) {
            return [];
        }

        $regexes = [];
        foreach ($matches[2] as $i => $prefix) {
            if (strlen($prefix) >= self::MIN_TEMPLATE_PREFIX_LENGTH) {
                // 'blogs.' . $blog_id is a number, like "blogs.$blog_id" (see isNumericHole()).
                $numeric   = $this->isNumericHole($matches[3][$i]);
                $regexes[] = '/^' . preg_quote($prefix, '/') . ($numeric ? '\d' : '.+$') . '/';
            }
        }

        return $regexes;
    }

    /**
     * @param array<int, string> $names
     * @param list<non-empty-string> $regexes
     * @return list<string>
     */
    private function namesFittingTemplates(array $names, array $regexes): array
    {
        $fitting = [];
        foreach ($names as $name) {
            foreach ($regexes as $regex) {
                if (preg_match($regex, $name) === 1) {
                    $fitting[] = $name;
                    break;
                }
            }
        }

        return $fitting;
    }

    // Turns a literal holding sprintf() placeholders ('edds_notice_%1$s_dismissed'), or, for a
    // double-quoted one, interpolated variables ("{$prefix}_version"), into an anchored regex
    // with each hole as ".+". Null when it can't be an option name template: no hole, a fixed
    // part holding anything but name characters (a sentence, markup, SQL), or a fixed start
    // shorter than MIN_TEMPLATE_PREFIX_LENGTH.
    /** @return non-empty-string|null */
    private function templateRegex(string $literal, bool $interpolates): ?string
    {
        if (!str_contains($literal, '%') && (!$interpolates || !str_contains($literal, '$'))) {
            return null;
        }

        $holes = $interpolates
            ? '/%(?:\d+\$)?[sd]|\{\$[^}]*\}|\$\w+(?:->\w+|\[[^\]]*\])*/'
            : '/%(?:\d+\$)?[sd]/';
        $parts = preg_split($holes, $literal);
        $count = preg_match_all($holes, $literal, $found);
        if ($parts === false || $count === false || $count === 0 || strlen($parts[0]) < self::MIN_TEMPLATE_PREFIX_LENGTH) {
            return null;
        }

        // A numeric hole holds a number only: ACF's 'site_%d' must not claim "site_reviews".
        $regex = '/^';
        foreach ($parts as $i => $part) {
            if (preg_match('/^[\w\-:.]*$/', $part) !== 1) {
                return null;
            }
            $hole   = $found[0][$i] ?? null;
            $regex .= preg_quote($part, '/') . match (true) {
                $hole === null                                => '',
                $this->isNumericHole($hole)                    => '\d+',
                default                                       => '.+',
            };
        }

        return $regex . '$/';
    }

    // %d, or a variable named as an ID ("site_$blog_id", "{$post->ID}"). The name is a naive
    // hint (ponytail: an ID held as a slug would be missed, its name fits nothing then).
    private function isNumericHole(string $hole): bool
    {
        return preg_match('/^%(?:\d+\$)?d$/', $hole) === 1
            || preg_match('/(?:^|[^a-z])id\W*$/i', $hole) === 1;
    }

    // Every run between two identical quotes with no quote or line break inside, overlapping ones
    // included (the lookahead is tried at every quote), so for a quote-free name, "it appears
    // here" means exactly what the former str_contains("'name'") test meant. 191 is the
    // option_name column length.
    /** @return list<array{string, string}> [quote, run] pairs */
    private function quotedRunsIn(string $content): array
    {
        $count = preg_match_all('/(?=([\'"])([^\'"\r\n]{1,191})\1)/', $content, $matches, PREG_SET_ORDER);
        if ($count === false || $count === 0) {
            return [];
        }

        $runs = [];
        foreach ($matches as $match) {
            $runs[] = [$match[1], $match[2]];
        }

        return $runs;
    }

    // Pruned before descending (not filtered after), so traversal never opens these directories
    // at all: this is most of the win (confirmed live: ~10-17s down to ~1.5-2.5s on a real site,
    // one active plugin's bundled QA-tool vendor/ alone was 19 of its 20MB). Justified, not
    // arbitrary: WordPress.org plugins keep third-party code, fixtures, and translation files out
    // of the PHP that actually calls get_option()/update_option() for the plugin's own options.
    private const array SKIPPED_DIR_NAMES = ['vendor', 'node_modules', 'tests', 'test', 'languages'];

    // What Loopress writes itself directly under wp-content/loopress/: no option name to find
    // there, and a profile log of a few MB is enough to exhaust the memory of the listing.
    private const array GENERATED_DIR_NAMES = ['container-cache', 'logs'];

    /** @return \Generator<string> */
    private function phpFilesIn(string $dir): \Generator
    {
        // A guess is optional: an unreadable folder (root or below) is skipped, never allowed to
        // fail the whole option listing. CATCH_GET_CHILD skips an unreadable subfolder.
        if (!is_readable($dir)) {
            return;
        }

        $generatedIn = defined('WP_CONTENT_DIR') ? WP_CONTENT_DIR . '/loopress' : null;
        $filter = new \RecursiveCallbackFilterIterator(
            new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS),
            static function (mixed $current) use ($generatedIn): bool {
                if (!$current instanceof \SplFileInfo || !$current->isDir()) {
                    return true;
                }

                $skipped = $current->getPath() === $generatedIn
                    ? [...self::SKIPPED_DIR_NAMES, ...self::GENERATED_DIR_NAMES]
                    : self::SKIPPED_DIR_NAMES;

                return !in_array($current->getFilename(), $skipped, true);
            },
        );
        $iterator = new \RecursiveIteratorIterator($filter, \RecursiveIteratorIterator::LEAVES_ONLY, \RecursiveIteratorIterator::CATCH_GET_CHILD);

        foreach ($iterator as $file) {
            if ($file instanceof \SplFileInfo && $file->isFile() && $file->isReadable() && $file->getExtension() === 'php') {
                yield $file->getPathname();
            }
        }
    }

    // Every plugin folder, active ones first: a deactivated plugin often leaves its options
    // behind, and they are worth naming too. Active ones first so they win a shared prefix.
    /** @return array<string, string|null> plugin slug => active_plugins entry, null when inactive */
    private function installedPluginEntries(): array
    {
        $entries = $this->activePluginEntries();
        $root = defined('WP_PLUGIN_DIR') ? WP_PLUGIN_DIR . '/' : '';
        if ($root === '' || !is_dir($root)) {
            return $entries;
        }

        $dirs = scandir($root);
        foreach ($dirs === false ? [] : $dirs as $dir) {
            if ($dir[0] !== '.' && is_dir($root . $dir)) {
                $entries[$dir] ??= null;
            }
        }

        return $entries;
    }

    /** @return array<string, string> plugin slug => active_plugins entry (slug/main-file.php) */
    private function activePluginEntries(): array
    {
        $active = get_option('active_plugins', []);
        if (!is_array($active)) {
            return [];
        }

        $entries = [];
        foreach ($active as $entry) {
            $slug = is_string($entry) ? strstr($entry, '/', true) : false;
            if (!is_string($entry) || $slug === false) {
                continue; // a single-file plugin (e.g. hello.php) has no folder slug
            }

            if ($slug !== '') {
                $entries[$slug] = $entry;
            }
        }

        return $entries;
    }

    // Below this, a slug's first hyphen-segment ("seo" from "seo-by-rank-math") is too generic to
    // trust as a prefix candidate on its own; it would match unrelated options from any plugin.
    private const int MIN_GUESS_SEGMENT_LENGTH = 4;

    // Best-effort only, unlike CORE_DEFAULT_OPTION_NAMES above: WordPress has no field linking an
    // option row to whichever plugin created it, so this is a naive prefix match against installed
    // plugins' folder slugs (dashes to underscores), plus the slug's first hyphen-segment as a
    // fallback (WordPress.org marketing suffixes like "-lite"/"-pro" routinely don't appear in the
    // plugin's own option prefix: confirmed live, "wpforms-lite" only matches via "wpforms").
    // Still expected to miss real matches whose prefix has no string relationship to the slug at
    // all (Yoast: slug "wordpress-seo", prefix "wpseo_"; RankMath: slug "seo-by-rank-math", prefix
    // "rank_math_") and, in principle, could false-positive on an unrelated option that happens to
    // share a prefix; callers must treat a non-null result as a hint, never a fact.
    /** @return array<string, string> option-name prefix (with trailing underscore) => plugin slug */
    private function pluginPrefixes(): array
    {
        $prefixes = [];
        foreach (array_keys($this->installedPluginEntries()) as $slug) {
            $candidates = [$slug];
            $firstSegment = strstr($slug, '-', true);
            if ($firstSegment !== false && strlen($firstSegment) >= self::MIN_GUESS_SEGMENT_LENGTH) {
                $candidates[] = $firstSegment;
            }

            foreach ($candidates as $candidate) {
                $prefix = str_replace('-', '_', $candidate) . '_';
                // First plugin to claim a prefix wins; a second, unrelated plugin colliding on
                // the same guessed prefix is rare enough not to warrant tracking every claimant.
                $prefixes[$prefix] ??= $slug;
            }
        }

        return $prefixes;
    }

    /** @param array<string, string> $pluginPrefixes */
    private function namingPrefix(string $name, array $pluginPrefixes): ?string
    {
        // A leading underscore commonly marks "internal" data (WordPress's own convention for
        // protected postmeta, echoed by some plugins for options too, e.g. WPForms' transients);
        // stripped before matching so it doesn't defeat an otherwise-correct prefix guess.
        $normalized = ltrim($name, '_');

        // The longest prefix wins: an add-on's "shop_recurring_" is more specific than "shop_".
        $best = null;
        foreach (array_keys($pluginPrefixes) as $prefix) {
            if (str_starts_with($normalized, $prefix) && ($best === null || strlen($prefix) > strlen($best))) {
                $best = $prefix;
            }
        }

        return $best;
    }
}
