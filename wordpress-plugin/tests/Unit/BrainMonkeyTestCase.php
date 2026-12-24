<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

use Brain\Monkey;
use PHPUnit\Framework\TestCase;

// Base of every test that stubs WordPress functions with Brain Monkey: sets it up before each
// test and tears it down after, which also verifies the Mockery expectations of the test.
// It stubs nothing itself, each test declares the WordPress functions it relies on.
abstract class BrainMonkeyTestCase extends TestCase
{
    use RefusesUnexpectedCalls;

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
    }

    protected function tearDown(): void
    {
        $this->tearDownMonkey();
        parent::tearDown();
    }
}
