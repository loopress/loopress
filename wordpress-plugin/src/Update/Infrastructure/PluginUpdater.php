<?php

declare(strict_types=1);

namespace Loopress\Update\Infrastructure;

use stdClass;
use WP_Error;

/**
 * Wires GithubReleaseChecker into WordPress's own plugin-update machinery, the same one
 * wordpress.org-hosted plugins use: pre_set_site_transient_update_plugins advertises the
 * update on the Plugins page (and to the bulk updater, WP-CLI, and auto-updates), and
 * plugins_api backs the "View version x.y.z details" thickbox. From there WordPress
 * downloads and installs loopress-full.zip through its own Plugin_Upgrader, no custom
 * download/unzip code needed here.
 *
 * This only works because loopress.php's Full build carries an `Update URI` header
 * pointing away from wordpress.org (see build-flavor.cjs): since WP 5.8, that header is
 * what tells wp_update_plugins() to skip its own wordpress.org lookup for this plugin and
 * leave the transient's entry for a third party (this class) to fill in instead.
 */
final readonly class PluginUpdater
{
    private const string PLUGIN_URI = 'https://github.com/loopress/loopress';
    private const string HOMEPAGE = 'https://loopress.dev';

    /** @psalm-api built by the DI container */
    public function __construct(
        private GithubReleaseChecker $checker,
        private bool $sourceCheckout = LOOPRESS_SOURCE_CHECKOUT,
    ) {
    }

    public function register(): void
    {
        add_filter('pre_set_site_transient_update_plugins', [$this, 'injectUpdate']);
        add_filter('plugins_api', [$this, 'pluginInformation'], 10, 3);
        add_filter('upgrader_pre_download', [$this, 'refuseIncompatiblePackage'], 10, 2);
        // Before core's own wp_update_plugins() on this hook (priority 10).
        add_action('load-update-core.php', [$this, 'forgetOnForceCheck'], 9);
    }

    /**
     * Dashboard > Updates rechecks plugins on every visit, but that recheck reads the 12h release
     * cache: without this, its "Check again" link (force-check=1) could not see a release
     * published since.
     */
    public function forgetOnForceCheck(): void
    {
        // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- a flag that only drops a cache, core reads it unverified too.
        if ((bool) ($_GET['force-check'] ?? false)) {
            $this->checker->forget();
        }
    }

    /** @psalm-api a WordPress filter callback: WordPress reads the return value */
    public function injectUpdate(mixed $transient): mixed
    {
        // WordPress core always builds this transient as `new stdClass()` (see
        // wp_update_plugins() in wp-admin/includes/update.php); checking the concrete class
        // rather than is_object() also lets PHPStan see that dynamic property access below is
        // safe, since stdClass is the one class it doesn't flag for undefined properties.
        if (!$transient instanceof stdClass) {
            return $transient;
        }
        if (!isset($transient->response) || !is_array($transient->response)) {
            $transient->response = [];
        }
        if (!isset($transient->no_update) || !is_array($transient->no_update)) {
            $transient->no_update = [];
        }

        $basename = $this->pluginBasename();
        // WordPress carries this transient's previous value forward for a plugin outside
        // wordpress.org like this one (its own wp_update_plugins() only ever touches entries
        // it checked itself), so a stale entry from an earlier cycle survives here unless
        // cleared before deciding this cycle's state below.
        unset($transient->response[$basename], $transient->no_update[$basename]);

        // A source checkout is updated with Git: offering a release would replace it, see
        // refuseIncompatiblePackage().
        if ($this->sourceCheckout) {
            return $transient;
        }

        $latest = $this->checker->getLatestVersion();

        if ($latest === null || !version_compare($latest, LOOPRESS_VERSION, '>')) {
            $transient->no_update[$basename] = $this->pluginItem(LOOPRESS_VERSION);

            return $transient;
        }

        $package = $this->checker->getLatestDownloadUrl();
        if ($package === null) {
            // A newer tag exists but its zip asset isn't attached yet (release still being
            // assembled by CI); skip this plugin for this cycle rather than claim either state.
            return $transient;
        }

        $transient->response[$basename] = $this->pluginItem($latest, $package, $this->checker->getLatestRequiresPhp());

        return $transient;
    }

    /**
     * Last check before WordPress downloads our zip: refuses a release that needs a newer PHP
     * than the server runs. requires_php on the update entry already keeps it out of automatic
     * updates and the update screens, but not every path reads it (the Installed Plugins bulk
     * update of older WordPress versions, WP-CLI), and installing it would leave the plugin
     * inactive behind loopress.php's guard until PHP is upgraded.
     *
     * @psalm-api a WordPress filter callback: WordPress reads the return value
     */
    public function refuseIncompatiblePackage(mixed $reply, mixed $package): mixed
    {
        if ($reply !== false || !is_string($package) || !$this->isLoopressPackage($package)) {
            return $reply;
        }

        // The site runs the plugin from a repo checkout, usually through a symlink. WordPress
        // deletes the old plugin directory after installing the new one, and that delete
        // follows the link: it would wipe the checkout, uncommitted work included.
        if ($this->sourceCheckout) {
            return new WP_Error('loopress_source_checkout', __('This site runs Loopress from a source checkout. Update it with Git, not from WordPress.', 'loopress'));
        }

        $requiresPhp = $this->checker->getLatestRequiresPhp();
        if ($requiresPhp === null) {
            // The release cache expired and GitHub did not answer: the requirement cannot be
            // verified, so do not install a package that may need a newer PHP.
            return new WP_Error('loopress_requires_php_unknown', __('Loopress could not check which PHP version this release needs. Try again in a few minutes.', 'loopress'));
        }
        if (version_compare(PHP_VERSION, $requiresPhp, '>=')) {
            return $reply;
        }

        return new WP_Error('loopress_requires_php', sprintf(
            /* translators: 1: the PHP version the release needs, e.g. 8.3. 2: the PHP version the server runs, e.g. 8.2.29. */
            __('This Loopress release needs PHP %1$s or newer, this server runs PHP %2$s. Ask your host to upgrade PHP, then update again.', 'loopress'),
            $requiresPhp,
            PHP_VERSION,
        ));
    }

    private function isLoopressPackage(string $package): bool
    {
        return $package !== ''
            && ($package === $this->checker->getLatestDownloadUrl()
                || preg_match('#^https://github\.com/loopress/loopress/releases/download/[^/]+/loopress-full\.zip$#', $package) === 1);
    }

    /** @psalm-api a WordPress filter callback: WordPress reads the return value */
    public function pluginInformation(mixed $result, string $action, mixed $args): mixed
    {
        if ($action !== 'plugin_information' || !is_object($args) || ($args->slug ?? null) !== $this->pluginSlug()) {
            return $result;
        }

        $info              = new stdClass();
        $info->name        = 'Loopress Full';
        $info->slug        = $this->pluginSlug();
        $info->version     = $this->checker->getLatestVersion() ?? LOOPRESS_VERSION;
        $info->requires_php = $this->checker->getLatestRequiresPhp() ?? '';
        $info->homepage    = self::HOMEPAGE;
        $info->sections    = [
            'description' => 'Loopress Full is distributed from GitHub Releases, not wordpress.org.',
        ];
        $info->download_link = $this->checker->getLatestDownloadUrl() ?? '';

        return $info;
    }

    /**
     * `requires_php` is what makes WordPress's automatic and bulk updates skip a release the
     * server's PHP cannot run, and Dashboard > Updates say so: the single "Update now" never
     * reads the new zip's own `Requires PHP` header.
     */
    private function pluginItem(string $version, ?string $package = null, ?string $requiresPhp = null): stdClass
    {
        $item              = new stdClass();
        $item->id          = self::PLUGIN_URI;
        $item->slug        = $this->pluginSlug();
        $item->plugin      = $this->pluginBasename();
        $item->new_version = $version;
        $item->url         = self::HOMEPAGE;
        $item->package     = $package ?? '';
        $item->icons       = [];
        $item->banners     = [];
        if ($requiresPhp !== null) {
            $item->requires_php = $requiresPhp;
        }

        return $item;
    }

    private function pluginSlug(): string
    {
        return LOOPRESS_PLUGIN_SLUG;
    }

    // loopress.php is always the entry file's basename in both editions (build-flavor.cjs
    // only ever changes the containing folder, never the filename), so the plugin basename
    // WordPress keys its update transient by never needs a live plugin_basename() lookup.
    private function pluginBasename(): string
    {
        return LOOPRESS_PLUGIN_SLUG . '/loopress.php';
    }
}
