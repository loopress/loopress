<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Update\RestApi;

use Brain\Monkey;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use Loopress\Update\Infrastructure\GithubReleaseChecker;
use Loopress\Update\RestApi\UpdateController;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class UpdateControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private GithubReleaseChecker&MockObject $checker;
    private UpdateController $controller;

    protected function setUp(): void
    {
        parent::setUp();

        $this->checker   = $this->createMock(GithubReleaseChecker::class);
        $this->controller = new UpdateController($this->checker);
    }

    public function test_reports_no_update_available_when_already_on_latest(): void
    {
        $this->checker->method('getLatestVersion')->willReturn(LOOPRESS_VERSION);

        $response = $this->controller->get_status();
        $data     = $response->get_data();

        $this->assertFalse(self::at($data, 'update_available'));
        $this->assertNull(self::at($data, 'release_url'));
        $this->assertSame(LOOPRESS_VERSION, self::at($data, 'current_version'));
        $this->assertSame(LOOPRESS_VERSION, self::at($data, 'latest_version'));
    }

    public function test_reports_no_update_available_when_checker_returns_null(): void
    {
        $this->checker->method('getLatestVersion')->willReturn(null);

        $response = $this->controller->get_status();
        $data     = $response->get_data();

        $this->assertFalse(self::at($data, 'update_available'));
        $this->assertNull(self::at($data, 'latest_version'));
        $this->assertNull(self::at($data, 'release_url'));
    }

    public function test_reports_update_available_with_a_github_release_url_when_a_newer_version_exists(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');

        $response = $this->controller->get_status();
        $data     = $response->get_data();

        $this->assertTrue(self::at($data, 'update_available'));
        $this->assertSame('2999.1.1', self::at($data, 'latest_version'));
        $this->assertSame(
            'https://github.com/loopress/loopress/releases/tag/wordpress-plugin%402999.1.1',
            self::at($data, 'release_url')
        );
    }

    public function test_a_newer_release_needing_a_newer_php_is_not_an_available_update(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestRequiresPhp')->willReturn('99.0');

        $data = $this->controller->get_status()->get_data();

        $this->assertFalse(self::at($data, 'update_available'));
        $this->assertTrue(self::at($data, 'php_too_old'));
        $this->assertSame('99.0', self::at($data, 'requires_php'));
        $this->assertSame('2999.1.1', self::at($data, 'latest_version'));
    }

    public function test_a_newer_release_the_server_php_can_run_is_available(): void
    {
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        $this->checker->method('getLatestRequiresPhp')->willReturn('8.0');

        $data = $this->controller->get_status()->get_data();

        $this->assertTrue(self::at($data, 'update_available'));
        $this->assertFalse(self::at($data, 'php_too_old'));
    }

    public function test_response_status_is_200(): void
    {
        $this->checker->method('getLatestVersion')->willReturn(null);

        $response = $this->controller->get_status();

        $this->assertSame(200, $response->status);
    }

    public function test_check_now_asks_github_again_and_refreshes_wordpress_update_data(): void
    {
        $this->checker->expects($this->once())->method('forget');
        $this->checker->method('getLatestVersion')->willReturn('2999.1.1');
        Monkey\Functions\expect('delete_site_transient')->once()->with('update_plugins');
        Monkey\Functions\expect('wp_update_plugins')->once();

        $data = $this->controller->check_now()->get_data();

        $this->assertTrue(self::at($data, 'update_available'));
        $this->assertSame('2999.1.1', self::at($data, 'latest_version'));
    }
}
