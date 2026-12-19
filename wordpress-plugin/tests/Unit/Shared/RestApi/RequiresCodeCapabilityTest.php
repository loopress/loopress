<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared\RestApi;

use Brain\Monkey;
use Brain\Monkey\Functions;
use PHPUnit\Framework\TestCase;
use WP_Error;

class RequiresCodeCapabilityTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
    }

    protected function tearDown(): void
    {
        Monkey\tearDown();
        parent::tearDown();
    }

    public function test_single_site_only_needs_the_capability(): void
    {
        Functions\when('is_multisite')->justReturn(false);
        Functions\expect('is_super_admin')->never();
        Functions\when('current_user_can')->alias(static fn(string $cap): bool => $cap === 'manage_options');

        $this->assertTrue(((new RequiresCodeCapabilityTestSubject())->codePermissionCallbackForTest())());
    }

    public function test_a_user_without_the_capability_is_refused(): void
    {
        Functions\when('is_multisite')->justReturn(false);
        Functions\when('current_user_can')->justReturn(false);

        $this->assertFalse(((new RequiresCodeCapabilityTestSubject())->codePermissionCallbackForTest())());
    }

    public function test_multisite_refuses_a_site_administrator_who_is_not_a_super_admin(): void
    {
        Functions\when('is_multisite')->justReturn(true);
        Functions\when('is_super_admin')->justReturn(false);
        Functions\when('current_user_can')->justReturn(true);

        $result = ((new RequiresCodeCapabilityTestSubject())->codePermissionCallbackForTest())();

        $this->assertInstanceOf(WP_Error::class, $result);
        $this->assertSame('loopress_multisite_super_admin_required', $result->get_error_code());
        $this->assertStringContainsString('super admin', $result->get_error_message());
    }

    public function test_multisite_allows_a_super_admin(): void
    {
        Functions\when('is_multisite')->justReturn(true);
        Functions\when('is_super_admin')->justReturn(true);
        Functions\when('current_user_can')->justReturn(true);

        $this->assertTrue(((new RequiresCodeCapabilityTestSubject())->codePermissionCallbackForTest())());
    }

    public function test_the_capability_can_be_another_one(): void
    {
        Functions\when('is_multisite')->justReturn(false);
        Functions\when('current_user_can')->alias(static fn(string $cap): bool => $cap === 'switch_themes');

        $subject = new RequiresCodeCapabilityTestSubject();

        $this->assertTrue(($subject->codePermissionCallbackForTest('switch_themes'))());
        $this->assertFalse(($subject->codePermissionCallbackForTest())());
    }
}
