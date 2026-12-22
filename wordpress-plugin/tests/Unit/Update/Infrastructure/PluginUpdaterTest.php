<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Update\Infrastructure;

use Brain\Monkey;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Update\Infrastructure\GithubReleaseChecker;
use Loopress\Update\Infrastructure\PluginUpdater;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;
use stdClass;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class PluginUpdaterTest extends BrainMonkeyTestCase
{
    private GithubReleaseChecker&MockObject $checker;
    private PluginUpdater $updater;

    protected function setUp(): void
    {
        parent::setUp();

        $this->checker = $this->createMock(GithubReleaseChecker::class);
        $this->updater = new PluginUpdater($this->checker);
    }

    public function test_ignores_a_non_object_transient(): void
    {
        $this->assertFalse($this->updater->injectUpdate(false));
    }

    public function test_reports_no_update_when_already_on_latest(): void
    {
        $this->checker->method('getLatestVersion')->willReturn(LOOPRESS_VERSION);

        $transient = $this->updater->injectUpdate(new stdClass());

        $this->assertArrayNotHasKey(LOOPRESS_PLUGIN_SLUG . '/loopress.php', $this->listIn($transient, 'response'));
        $this->assertArrayHasKey(LOOPRESS_PLUGIN_SLUG . '/loopress.php', $this->listIn($transient, 'no_update'));
        $this->assertSame(LOOPRESS_VERSION, $this->entryIn($transient, 'no_update', LOOPRESS_PLUGIN_SLUG . '/loopress.php')->new_version);
    }

    // WordPress carries the previous transient value forward for a plugin outside
    // wordpress.org: it does not hand this filter a blank object each cycle. Without
    // clearing the stale entry first, a plugin that was updatable last cycle would keep
    // being advertised even after updating (or after the check stops finding an update).
    public function test_clears_a_stale_response_entry_left_from_a_previous_cycle(): void
    {
        $this->checker->method('getLatestVersion')->willReturn(LOOPRESS_VERSION);
        $basename  = LOOPRESS_PLUGIN_SLUG . '/loopress.php';
        $transient = new stdClass();
        $transient->response = [$basename => (object) ['new_version' => '1999.1.1']];

        $result = $this->updater->injectUpdate($transient);

        $this->assertArrayNotHasKey($basename, $this->listIn($result, 'response'));
        $this->assertArrayHasKey($basename, $this->listIn($result, 'no_update'));
    }

    public function test_reports_no_update_when_the_checker_finds_nothing(): void
    {
        $this->checker->method('getLatestVersion')->willReturn(null);

        $transient = $this->updater->injectUpdate(new stdClass());

        $this->assertArrayHasKey(LOOPRESS_PLUGIN_SLUG . '/loopress.php', $this->listIn($transient, 'no_update'));
    }

    public function test_advertises_an_update_with_the_github_zip_as_the_package(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');

        $transient = $this->updater->injectUpdate(new stdClass());

        $basename = LOOPRESS_PLUGIN_SLUG . '/loopress.php';
        $this->assertArrayHasKey($basename, $this->listIn($transient, 'response'));
        $this->assertSame('2999.1.1', $this->entryIn($transient, 'response', $basename)->new_version);
        $this->assertSame('https://example.com/loopress-full.zip', $this->entryIn($transient, 'response', $basename)->package);
        $this->assertSame(LOOPRESS_PLUGIN_SLUG, $this->entryIn($transient, 'response', $basename)->slug);
        $this->assertSame($basename, $this->entryIn($transient, 'response', $basename)->plugin);
    }

    // Without it, WordPress's automatic updater would install a release the server's PHP
    // cannot run: core skips an update only when its entry carries requires_php.
    public function test_advertises_the_minimum_php_of_the_release(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $this->checker->method('getLatestRequiresPhp')->willReturn('8.3');

        $transient = $this->updater->injectUpdate(new stdClass());

        $this->assertSame('8.3', $this->entryIn($transient, 'response', LOOPRESS_PLUGIN_SLUG . '/loopress.php')->requires_php);
    }

    public function test_skips_the_plugin_for_this_cycle_when_a_newer_tag_has_no_zip_asset_yet(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestDownloadUrl')->willReturn(null);
        $basename  = LOOPRESS_PLUGIN_SLUG . '/loopress.php';
        $transient = new stdClass();
        // Seeded with stale entries in both arrays from a previous cycle, to prove this
        // inconclusive cycle clears them rather than leaving an old state to linger.
        $transient->no_update = [$basename => (object) ['new_version' => LOOPRESS_VERSION]];

        $result = $this->updater->injectUpdate($transient);

        $this->assertArrayNotHasKey($basename, $this->listIn($result, 'response'));
        $this->assertArrayNotHasKey($basename, $this->listIn($result, 'no_update'));
    }

    public function test_clears_a_stale_no_update_entry_when_an_update_becomes_available(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $basename  = LOOPRESS_PLUGIN_SLUG . '/loopress.php';
        $transient = new stdClass();
        $transient->no_update = [$basename => (object) ['new_version' => LOOPRESS_VERSION]];

        $result = $this->updater->injectUpdate($transient);

        $this->assertArrayNotHasKey($basename, $this->listIn($result, 'no_update'));
        $this->assertArrayHasKey($basename, $this->listIn($result, 'response'));
    }

    public function test_refuses_to_download_a_release_that_needs_a_newer_php(): void
    {
        Monkey\Functions\stubTranslationFunctions();
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $this->checker->method('getLatestRequiresPhp')->willReturn('99.0');

        $reply = $this->updater->refuseIncompatiblePackage(false, 'https://example.com/loopress-full.zip');

        $this->assertInstanceOf(\WP_Error::class, $reply);
        $this->assertSame('loopress_requires_php', $reply->get_error_code());
    }

    public function test_lets_a_release_the_server_php_can_run_download(): void
    {
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $this->checker->method('getLatestRequiresPhp')->willReturn('8.0');

        $this->assertFalse($this->updater->refuseIncompatiblePackage(false, 'https://example.com/loopress-full.zip'));
    }

    public function test_refuses_a_loopress_package_when_the_requirement_cannot_be_verified(): void
    {
        Monkey\Functions\stubTranslationFunctions();
        $this->checker->method('getLatestDownloadUrl')->willReturn(null);
        $this->checker->method('getLatestRequiresPhp')->willReturn(null);

        $reply = $this->updater->refuseIncompatiblePackage(false, 'https://github.com/loopress/loopress/releases/download/wordpress-plugin@2027.1.0/loopress-full.zip');

        $this->assertInstanceOf(\WP_Error::class, $reply);
        $this->assertSame('loopress_requires_php_unknown', $reply->get_error_code());
    }

    // WordPress deletes the old plugin directory through the symlink a dev site uses, so an
    // update would wipe the checkout: a stale entry from before the site was linked goes too.
    public function test_advertises_nothing_on_a_source_checkout(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $basename  = LOOPRESS_PLUGIN_SLUG . '/loopress.php';
        $transient = new stdClass();
        $transient->response = [$basename => (object) ['new_version' => '2999.1.1']];

        $result = (new PluginUpdater($this->checker, true))->injectUpdate($transient);

        $this->assertArrayNotHasKey($basename, $this->listIn($result, 'response'));
        $this->assertArrayNotHasKey($basename, $this->listIn($result, 'no_update'));
    }

    public function test_refuses_to_download_a_release_over_a_source_checkout(): void
    {
        Monkey\Functions\stubTranslationFunctions();
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $this->checker->method('getLatestRequiresPhp')->willReturn('8.0');

        $reply = (new PluginUpdater($this->checker, true))->refuseIncompatiblePackage(false, 'https://example.com/loopress-full.zip');

        $this->assertInstanceOf(\WP_Error::class, $reply);
        $this->assertSame('loopress_source_checkout', $reply->get_error_code());
    }

    public function test_leaves_other_packages_alone(): void
    {
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $this->checker->method('getLatestRequiresPhp')->willReturn('99.0');

        $this->assertFalse($this->updater->refuseIncompatiblePackage(false, 'https://example.com/other-plugin.zip'));
    }

    public function test_plugin_information_ignores_other_actions(): void
    {
        $args = (object) ['slug' => LOOPRESS_PLUGIN_SLUG];

        $this->assertSame('unchanged', $this->updater->pluginInformation('unchanged', 'query_plugins', $args));
    }

    public function test_plugin_information_ignores_a_different_slug(): void
    {
        $args = (object) ['slug' => 'some-other-plugin'];

        $this->assertSame('unchanged', $this->updater->pluginInformation('unchanged', 'plugin_information', $args));
    }

    public function test_plugin_information_returns_details_for_the_matching_slug(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestDownloadUrl')->willReturn('https://example.com/loopress-full.zip');
        $this->checker->method('getLatestRequiresPhp')->willReturn('8.3');
        $args = (object) ['slug' => LOOPRESS_PLUGIN_SLUG];

        $info = $this->updater->pluginInformation(false, 'plugin_information', $args);

        $this->assertInstanceOf(\stdClass::class, $info);
        $this->assertSame(LOOPRESS_PLUGIN_SLUG, $info->slug);
        $this->assertSame('2999.1.1', $info->version);
        $this->assertSame('https://example.com/loopress-full.zip', $info->download_link);
        $this->assertSame('8.3', $info->requires_php);
    }

    public function test_check_again_on_the_updates_screen_drops_the_release_cache(): void
    {
        $this->checker->expects($this->once())->method('forget');
        $_GET['force-check'] = '1';

        try {
            $this->updater->forgetOnForceCheck();
        } finally {
            unset($_GET['force-check']);
        }
    }

    public function test_a_plain_visit_to_the_updates_screen_keeps_the_release_cache(): void
    {
        $this->checker->expects($this->never())->method('forget');

        $this->updater->forgetOnForceCheck();
    }

    /** @return array<mixed> */
    private function listIn(mixed $transient, string $field): array
    {
        $this->assertInstanceOf(stdClass::class, $transient);
        $value = get_object_vars($transient)[$field] ?? null;
        $this->assertIsArray($value);

        return $value;
    }

    private function entryIn(mixed $transient, string $field, string $basename): stdClass
    {
        $entry = $this->listIn($transient, $field)[$basename] ?? null;
        $this->assertInstanceOf(stdClass::class, $entry);

        return $entry;
    }
}
