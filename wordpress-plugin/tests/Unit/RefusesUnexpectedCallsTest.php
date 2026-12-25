<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

use Brain\Monkey;
use Brain\Monkey\Functions;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\TestCase;

class RefusesUnexpectedCallsTest extends TestCase
{
    use RefusesUnexpectedCalls;

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
    }

    public function test_a_call_beside_the_expected_ones_fails_the_test(): void
    {
        Functions\expect('delete_option')->once()->with('expected');
        delete_option('expected');
        delete_option('another');

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('delete_option');

        $this->tearDownMonkey();
    }

    public function test_the_expected_calls_and_the_plain_stubs_are_accepted(): void
    {
        Functions\when('get_option')->justReturn('value');
        Functions\expect('delete_option')->once()->with('expected');
        delete_option('expected');

        $this->assertSame('value', get_option('anything'));
        $this->tearDownMonkey();
    }
}
