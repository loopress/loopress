<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Update\Infrastructure;

use Brain\Monkey\Functions;
use Loopress\Tests\Stubs\FakeClientException;
use Loopress\Tests\Stubs\FakeHttpClient;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Update\Infrastructure\GithubReleaseChecker;
use Loopress\Update\Infrastructure\UsagePing;
use Nyholm\Psr7\Response;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\MockObject\MockObject;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class GithubReleaseCheckerTest extends BrainMonkeyTestCase
{
    private FakeHttpClient $httpClient;
    private GithubReleaseChecker $checker;
    private UsagePing&MockObject $usagePing;

    protected function setUp(): void
    {
        parent::setUp();
        $this->httpClient = new FakeHttpClient();
        $this->usagePing  = $this->createMock(UsagePing::class);
        $this->checker    = new GithubReleaseChecker($this->httpClient, $this->usagePing);
    }

    /** @param array<int, array<string, mixed>> $releases */
    private function stubReleasesResponse(array $releases): void
    {
        $this->httpClient->willReturn(new Response(200, [], json_encode($releases, JSON_THROW_ON_ERROR)));
    }

    private function stubReadme(string $version, string $readme, int $status = 200): void
    {
        $this->httpClient->willReturnFor($this->readmeUrl($version), new Response($status, [], $readme));
    }

    private function readmeUrl(string $version): string
    {
        return 'https://raw.githubusercontent.com/loopress/loopress/wordpress-plugin%40' . $version . '/wordpress-plugin/readme.txt';
    }

    public function test_sends_the_usage_ping_on_a_cache_miss(): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\when('set_transient')->justReturn(true);
        $this->stubReleasesResponse([]);
        $this->usagePing->expects($this->once())->method('send');

        $this->checker->getLatestVersion();
        $this->checker->getLatestDownloadUrl();
    }

    public function test_does_not_send_the_usage_ping_on_a_cache_hit(): void
    {
        Functions\when('get_transient')->justReturn('');
        $this->usagePing->expects($this->never())->method('send');

        $this->checker->getLatestVersion();
    }

    public function test_returns_cached_version_without_calling_github(): void
    {
        Functions\when('get_transient')->justReturn(['version' => '2026.8.1', 'zip_url' => 'https://example.com/loopress-full.zip', 'requires_php' => '8.2']);

        $this->assertSame('2026.8.1', $this->checker->getLatestVersion());
        $this->assertNull($this->httpClient->lastRequest);
    }

    public function test_returns_cached_download_url_without_calling_github(): void
    {
        Functions\when('get_transient')->justReturn(['version' => '2026.8.1', 'zip_url' => 'https://example.com/loopress-full.zip', 'requires_php' => '8.2']);

        $this->assertSame('https://example.com/loopress-full.zip', $this->checker->getLatestDownloadUrl());
        $this->assertNull($this->httpClient->lastRequest);
    }

    public function test_returns_null_when_cache_holds_the_empty_string_sentinel(): void
    {
        Functions\when('get_transient')->justReturn('');

        $this->assertNull($this->checker->getLatestVersion());
        $this->assertNull($this->checker->getLatestDownloadUrl());
        $this->assertNull($this->httpClient->lastRequest);
    }

    public function test_extracts_version_and_zip_url_from_the_wordpress_plugin_release(): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\expect('set_transient')->once()->with(
            'loopress_full_latest_release',
            [
                'version'      => '2026.8.1',
                'zip_url'      => 'https://github.com/loopress/loopress/releases/download/wordpress-plugin@2026.8.1/loopress-full.zip',
                'requires_php' => '8.3',
            ],
            12 * HOUR_IN_SECONDS,
        );
        $this->stubReadme('2026.8.1', "=== Loopress ===\r\nRequires at least: 6.4\r\nRequires PHP: 8.3\r\nStable tag: 2026.8.1\r\n");
        $this->stubReleasesResponse([
            ['tag_name' => '@loopress/cli@4.2.0'],
            [
                'tag_name' => 'wordpress-plugin@2026.8.1',
                'assets'   => [
                    ['name' => 'loopress-light.zip', 'browser_download_url' => 'https://github.com/loopress/loopress/releases/download/wordpress-plugin@2026.8.1/loopress-light.zip'],
                    ['name' => 'loopress-full.zip', 'browser_download_url' => 'https://github.com/loopress/loopress/releases/download/wordpress-plugin@2026.8.1/loopress-full.zip'],
                ],
            ],
        ]);

        $this->assertSame('2026.8.1', $this->checker->getLatestVersion());
        $this->assertSame('8.3', $this->checker->getLatestRequiresPhp());
        $this->assertSame(
            ['https://api.github.com/repos/loopress/loopress/releases?per_page=10', $this->readmeUrl('2026.8.1')],
            $this->httpClient->requestedUrls,
        );
    }

    public function test_download_url_is_null_when_the_matching_release_has_no_zip_asset_yet(): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\when('set_transient')->justReturn(true);
        $this->stubReleasesResponse([
            ['tag_name' => 'wordpress-plugin@2026.8.1', 'assets' => []],
        ]);
        $this->stubReadme('2026.8.1', "Requires PHP: 8.2\n");

        $this->assertSame('2026.8.1', $this->checker->getLatestVersion());
        $this->assertNull($this->checker->getLatestDownloadUrl());
    }

    public function test_caches_null_as_the_empty_string_sentinel_when_no_plugin_release_is_found(): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\expect('set_transient')->once()->with('loopress_full_latest_release', '', 12 * HOUR_IN_SECONDS);
        $this->stubReleasesResponse([
            ['tag_name' => '@loopress/cli@4.2.0'],
        ]);

        $this->assertNull($this->checker->getLatestVersion());
        $this->assertNull($this->checker->getLatestDownloadUrl());
    }

    public function test_returns_null_on_network_error_without_throwing(): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\when('set_transient')->justReturn(true);
        $this->httpClient->willThrow(new FakeClientException('Could not resolve host'));

        $this->assertNull($this->checker->getLatestVersion());
    }

    public function test_returns_null_on_malformed_json_response(): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\when('set_transient')->justReturn(true);
        $this->httpClient->willReturn(new Response(200, [], 'not json'));

        $this->assertNull($this->checker->getLatestVersion());
    }

    public function test_forget_drops_the_cache_so_the_next_read_asks_github_again(): void
    {
        $cache = ['version' => '2026.8.1', 'zip_url' => null, 'requires_php' => '8.2'];
        Functions\when('get_transient')->alias(static function () use (&$cache): mixed {
            return $cache;
        });
        Functions\expect('delete_transient')->once()->with('loopress_full_latest_release')
            ->andReturnUsing(static function () use (&$cache): bool {
                $cache = false;

                return true;
            });
        Functions\when('set_transient')->justReturn(true);
        $this->stubReleasesResponse([['tag_name' => 'wordpress-plugin@2026.9.0', 'assets' => []]]);
        $this->stubReadme('2026.9.0', "Requires PHP: 8.3\n");

        $this->assertSame('2026.8.1', $this->checker->getLatestVersion());
        $this->checker->forget();
        $this->assertSame('2026.9.0', $this->checker->getLatestVersion());
    }

    /** @return iterable<string, array{0: string, 1: int}> */
    public static function unreadableReadmes(): iterable
    {
        yield 'no Requires PHP line' => ["=== Loopress ===\nStable tag: 2026.9.0\n", 200];
        yield 'not a version' => ["Requires PHP: soon\n", 200];
        yield 'readme missing at the tag' => ['404: Not Found', 404];
    }

    // A missed update is better than a fatal error: a release whose minimum PHP is unknown
    // is not advertised, and that result is cached like any other "nothing found".
    #[DataProvider('unreadableReadmes')]
    public function test_does_not_advertise_a_release_whose_minimum_php_cannot_be_read(string $readme, int $status): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\expect('set_transient')->once()->with('loopress_full_latest_release', '', 12 * HOUR_IN_SECONDS);
        $this->stubReleasesResponse([['tag_name' => 'wordpress-plugin@2026.9.0', 'assets' => []]]);
        $this->stubReadme('2026.9.0', $readme, $status);

        $this->assertNull($this->checker->getLatestVersion());
        $this->assertNull($this->checker->getLatestRequiresPhp());
    }

    public function test_does_not_advertise_a_release_when_its_readme_cannot_be_fetched(): void
    {
        Functions\when('get_transient')->justReturn(false);
        Functions\when('set_transient')->justReturn(true);
        $this->stubReleasesResponse([['tag_name' => 'wordpress-plugin@2026.9.0', 'assets' => []]]);
        $this->httpClient->willReturnFor($this->readmeUrl('2026.9.0'), new FakeClientException('Could not resolve host'));

        $this->assertNull($this->checker->getLatestVersion());
    }

    public function test_returns_the_cached_minimum_php_without_calling_github(): void
    {
        Functions\when('get_transient')->justReturn(['version' => '2026.9.0', 'zip_url' => null, 'requires_php' => '8.3']);

        $this->assertSame('8.3', $this->checker->getLatestRequiresPhp());
        $this->assertNull($this->httpClient->lastRequest);
    }

    // Cached by a build that did not read the minimum PHP yet: asked again, never advertised
    // without it.
    public function test_refetches_a_cached_release_that_has_no_minimum_php(): void
    {
        Functions\when('get_transient')->justReturn(['version' => '2026.8.1', 'zip_url' => null]);
        Functions\when('set_transient')->justReturn(true);
        $this->stubReleasesResponse([['tag_name' => 'wordpress-plugin@2026.9.0', 'assets' => []]]);
        $this->stubReadme('2026.9.0', "Requires PHP: 8.3\n");

        $this->assertSame('2026.9.0', $this->checker->getLatestVersion());
        $this->assertSame('8.3', $this->checker->getLatestRequiresPhp());
    }
}
