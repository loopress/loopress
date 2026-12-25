<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

use Brain\Monkey;
use Mockery\Expectation;
use Mockery\ExpectationDirector;
use Mockery\ExpectationInterface;

/**
 * `Functions\expect('delete_option')->once()->with('a')` also accepts `delete_option('b')`: Brain
 * Monkey leaves a permissive default expectation on the function, and Mockery falls back to it when
 * the arguments match no other one. A test about what is deleted would then never see an extra
 * deletion.
 */
trait RefusesUnexpectedCalls
{
    /** Tears Brain Monkey down, and fails the test if a function was called with arguments it did not expect. */
    private function tearDownMonkey(): void
    {
        $unexpected = $this->unexpectedCalls();
        Monkey\tearDown();

        // Not an assertion: one here would count for every test, and hide those that check nothing.
        if ($unexpected !== []) {
            $this->fail('Called with arguments that none of its expectations accept: ' . implode(', ', $unexpected));
        }
    }

    /** @return list<string> the functions a default expectation answered although the test set its own */
    private function unexpectedCalls(): array
    {
        $names = [];
        foreach (\Mockery::getContainer()->getMocks() as $mock) {
            // On every generated mock, but not in Mockery's own interface.
            if (!method_exists($mock, 'mockery_getExpectations')) {
                continue;
            }

            /** @var array<string, ExpectationDirector> $directors */
            $directors = $mock->mockery_getExpectations();
            foreach ($directors as $name => $director) {
                if ($director->getExpectations() !== [] && array_filter($director->getDefaultExpectations(), $this->wasCalled(...)) !== []) {
                    $names[] = $name;
                }
            }
        }

        return $names;
    }

    private function wasCalled(ExpectationInterface $expectation): bool
    {
        // Mockery has no public reading of how many times an expectation was used.
        return $expectation instanceof Expectation
            && (new \ReflectionProperty(Expectation::class, '_actualCount'))->getValue($expectation) > 0;
    }
}
