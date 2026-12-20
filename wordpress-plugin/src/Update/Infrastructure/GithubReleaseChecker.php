<?php

declare(strict_types=1);

namespace Loopress\Update\Infrastructure;

use Loopress\Shared\Narrow;
use Nyholm\Psr7\Request;
use Psr\Http\Client\ClientExceptionInterface;
use Psr\Http\Client\ClientInterface;

class GithubReleaseChecker
{
    private const int CACHE_TTL = 12 * HOUR_IN_SECONDS;
    private const string CACHE_KEY = 'loopress_full_latest_release';
    private const string RELEASES_URL = 'https://api.github.com/repos/loopress/loopress/releases?per_page=10';
    // The repo also publishes @loopress/cli releases; only the wordpress-plugin@ tag is ours.
    private const string TAG_PREFIX = 'wordpress-plugin@';
    // Matches the asset name .github/workflows/release.yml attaches to every
    // wordpress-plugin@ release (see the "Build and zip both plugin editions" step).
    private const string ZIP_ASSET_NAME = 'loopress-full.zip';
    // The release's own readme.txt, at its tag: the minimum PHP must come from the release,
    // never from the running code, or a release raising it would reach sites too old for it.
    private const string README_URL = 'https://raw.githubusercontent.com/loopress/loopress/%s/wordpress-plugin/readme.txt';

    /** @var array{version: string, zip_url: ?string, requires_php: string}|null */
    private ?array $releaseCache = null;
    private bool $releaseCacheLoaded = false;

    /** @psalm-api built by the DI container */
    public function __construct(
        private readonly ClientInterface $httpClient,
        private readonly UsagePing $usagePing,
    ) {
    }

    /**
     * Latest published Loopress Full version, or null if it could not be determined
     * (network failure, unexpected response, or no matching release in the fetched
     * window). Never throws: this runs on every cached admin page load, a GitHub hiccup
     * must not break wp-admin, it should just skip the notice for this cycle.
     */
    public function getLatestVersion(): ?string
    {
        return $this->getLatestRelease()['version'] ?? null;
    }

    /**
     * Direct download URL of the loopress-full.zip asset attached to the latest matching
     * release, or null if no newer release (or no matching zip asset on it) could be found.
     * Handed straight to WordPress as the update package, see PluginUpdater.
     */
    public function getLatestDownloadUrl(): ?string
    {
        return $this->getLatestRelease()['zip_url'] ?? null;
    }

    /**
     * Minimum PHP version of the latest release, read from the `Requires PHP` line of its
     * readme.txt. Handed to WordPress as `requires_php`, which is what makes auto-updates and
     * bulk updates skip a release the server's PHP cannot run, see PluginUpdater.
     */
    public function getLatestRequiresPhp(): ?string
    {
        return $this->getLatestRelease()['requires_php'] ?? null;
    }

    /**
     * Drops the cached release so the next read asks GitHub again: the admin page's "Check for
     * updates" button and Dashboard > Updates' "Check again" link, see PluginUpdater.
     */
    public function forget(): void
    {
        delete_transient(self::CACHE_KEY);
        $this->releaseCache       = null;
        $this->releaseCacheLoaded = false;
    }

    /**
     * Memoized per instance, not just per transient: PluginUpdater calls both
     * getLatestVersion() and getLatestDownloadUrl() on the same request, and without this
     * a transient cache miss would hit GitHub (and re-run set_transient) twice.
     *
     * @return array{version: string, zip_url: ?string, requires_php: string}|null
     */
    private function getLatestRelease(): ?array
    {
        if ($this->releaseCacheLoaded) {
            return $this->releaseCache;
        }

        $cached = get_transient(self::CACHE_KEY);
        // A release cached without its minimum PHP (by a build older than this check) is
        // asked again rather than advertised without it.
        if ($cached === '' || (is_array($cached) && is_string($cached['requires_php'] ?? null))) {
            // Shape checked, not trusted: a transient is whatever was stored under this key.
            $cached      = is_array($cached) ? $cached : [];
            $version     = $cached['version'] ?? null;
            $zipUrl      = $cached['zip_url'] ?? null;
            $zipUrl      = is_string($zipUrl) ? $zipUrl : null;
            $requiresPhp = $cached['requires_php'] ?? null;
            $release     = is_string($version) && is_string($requiresPhp)
                ? ['version' => $version, 'zip_url' => $zipUrl, 'requires_php' => $requiresPhp]
                : null;
        } else {
            $release = $this->fetchLatestRelease();
            // Piggybacks on this 12h cache miss so the usage ping (Analytics.md) needs no
            // cron of its own: at most two pings a day per site. Non-blocking and independent
            // of the GitHub result, an api outage never affects the update check.
            $this->usagePing->send();
            // Empty string, not false, caches a "checked, nothing found" result: get_transient()
            // itself returns false on a cache miss, so caching false here would be
            // indistinguishable from never having checked, and every admin page load would hit
            // GitHub again.
            set_transient(self::CACHE_KEY, $release ?? '', self::CACHE_TTL);
        }

        $this->releaseCache       = $release;
        $this->releaseCacheLoaded = true;

        return $release;
    }

    /** @return array{version: string, zip_url: ?string, requires_php: string}|null */
    private function fetchLatestRelease(): ?array
    {
        try {
            $response = $this->httpClient->sendRequest(new Request('GET', self::RELEASES_URL));
        } catch (ClientExceptionInterface) {
            return null;
        }

        $releases = json_decode((string) $response->getBody(), true);
        if (!is_array($releases)) {
            return null;
        }

        foreach ($releases as $release) {
            $tag = is_array($release) ? ($release['tag_name'] ?? null) : null;
            if (is_string($tag) && str_starts_with($tag, self::TAG_PREFIX)) {
                $requiresPhp = $this->fetchRequiresPhp($tag);

                // Not advertised when its minimum PHP is unknown: a missed update is better
                // than a fatal error on a server too old for the release.
                return $requiresPhp === null ? null : [
                    'version'      => substr($tag, strlen(self::TAG_PREFIX)),
                    'zip_url'      => $this->findZipAssetUrl(Narrow::map($release)),
                    'requires_php' => $requiresPhp,
                ];
            }
        }

        return null;
    }

    private function fetchRequiresPhp(string $tag): ?string
    {
        try {
            $response = $this->httpClient->sendRequest(new Request('GET', sprintf(self::README_URL, rawurlencode($tag))));
        } catch (ClientExceptionInterface) {
            return null;
        }

        if ($response->getStatusCode() !== 200) {
            return null;
        }

        // The readme line `Requires PHP: 8.2`.
        preg_match('/^Requires PHP:[ \t]*(\d+(?:\.\d+){0,2})[ \t\r]*$/mi', (string) $response->getBody(), $matches);

        return $matches[1] ?? null;
    }

    /** @param array<string, mixed> $release */
    private function findZipAssetUrl(array $release): ?string
    {
        $assets = $release['assets'] ?? null;
        if (!is_array($assets)) {
            return null;
        }

        foreach ($assets as $asset) {
            if (!is_array($asset) || ($asset['name'] ?? null) !== self::ZIP_ASSET_NAME) {
                continue;
            }

            $url = $asset['browser_download_url'] ?? null;

            return is_string($url) ? $url : null;
        }

        return null;
    }
}
