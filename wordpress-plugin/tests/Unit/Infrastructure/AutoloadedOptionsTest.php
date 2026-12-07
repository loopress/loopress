<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Infrastructure;

use Brain\Monkey;
use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use Loopress\Infrastructure\AutoloadedOptions;
use PHPUnit\Framework\TestCase;

class AutoloadedOptionsTest extends TestCase
{
    /** @var array<string, array{value: mixed, autoload: bool}> In-memory wp_options. */
    private array $options = [];

    private int $writes = 0;

    /** @var array<array-key, mixed> WordPress's cached misses (`notoptions`). */
    private array $notoptions = [];

    private bool $failInserts = false;

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();

        Functions\when('get_option')->alias(fn (string $name, mixed $fallback = false): mixed => array_key_exists($name, $this->options) ? $this->options[$name]['value'] : $fallback);
        Functions\when('wp_load_alloptions')->alias(fn (): array => array_map(
            static fn (array $row): mixed => $row['value'],
            array_filter($this->options, static fn (array $row): bool => $row['autoload']),
        ));
        Functions\when('wp_cache_get')->alias(fn (): array => $this->notoptions);
        Functions\when('wp_cache_set')->alias(function (string $key, array $value): bool {
            $this->notoptions = $value;
            return true;
        });
        Functions\when('add_option')->alias(function (string $name, mixed $value, string $deprecated, bool $autoload): bool {
            if ($this->failInserts || array_key_exists($name, $this->options)) {
                return false;
            }
            $this->options[$name] = ['value' => $value, 'autoload' => $autoload];
            $this->writes++;
            return true;
        });
        Functions\when('delete_option')->alias(function (string $name): bool {
            unset($this->options[$name]);
            return true;
        });
        Functions\when('update_option')->alias(function (string $name, mixed $value, ?bool $autoload = null): bool {
            $this->options[$name] = ['value' => $value, 'autoload' => (bool) $autoload];
            $this->writes++;
            return true;
        });
    }

    protected function tearDown(): void
    {
        Monkey\tearDown();
        parent::tearDown();
    }

    public function test_creates_every_missing_option_autoloaded_with_its_empty_value(): void
    {
        Filters\expectApplied(AutoloadedOptions::FILTER)->andReturn(['loopress_a' => [], 'loopress_b' => 0]);

        AutoloadedOptions::ensure();

        $this->assertSame(['value' => [], 'autoload' => true], $this->options['loopress_a']);
        $this->assertSame(['value' => 0, 'autoload' => true], $this->options['loopress_b']);
    }

    public function test_forgets_the_cached_miss_so_add_option_checks_the_row_again(): void
    {
        $this->notoptions = ['loopress_a' => true, 'unrelated' => true];
        Filters\expectApplied(AutoloadedOptions::FILTER)->andReturn(['loopress_a' => []]);

        AutoloadedOptions::ensure();

        $this->assertSame(['unrelated' => true], $this->notoptions);
    }

    public function test_a_failed_insert_leaves_the_marker_unwritten_so_the_next_request_retries(): void
    {
        $this->failInserts = true;
        Filters\expectApplied(AutoloadedOptions::FILTER)->andReturn(['loopress_a' => []]);

        AutoloadedOptions::ensure();

        $this->assertArrayNotHasKey(AutoloadedOptions::MARKER_OPTION, $this->options);
    }

    public function test_rewrites_a_row_stored_with_autoload_off_and_keeps_its_value(): void
    {
        $this->options['loopress_a'] = ['value' => ['x' => 'boom'], 'autoload' => false];
        Filters\expectApplied(AutoloadedOptions::FILTER)->andReturn(['loopress_a' => []]);

        AutoloadedOptions::ensure();

        $this->assertSame(['value' => ['x' => 'boom'], 'autoload' => true], $this->options['loopress_a']);
    }

    public function test_leaves_an_autoloaded_row_alone(): void
    {
        $this->options['loopress_a'] = ['value' => ['slug' => []], 'autoload' => true];
        Filters\expectApplied(AutoloadedOptions::FILTER)->andReturn(['loopress_a' => []]);

        AutoloadedOptions::ensure();

        $this->assertSame(['value' => ['slug' => []], 'autoload' => true], $this->options['loopress_a']);
    }

    public function test_runs_once_per_set_of_names(): void
    {
        Filters\expectApplied(AutoloadedOptions::FILTER)->andReturn(['loopress_a' => []]);
        AutoloadedOptions::ensure();
        $writes = $this->writes;

        unset($this->options['loopress_a']);
        AutoloadedOptions::ensure();

        $this->assertSame($writes, $this->writes);
        $this->assertTrue($this->options[AutoloadedOptions::MARKER_OPTION]['autoload']);
    }

    public function test_runs_again_when_a_module_adds_an_option(): void
    {
        Filters\expectApplied(AutoloadedOptions::FILTER)->andReturn(['loopress_a' => []], ['loopress_a' => [], 'loopress_b' => []]);

        AutoloadedOptions::ensure();
        AutoloadedOptions::ensure();

        $this->assertArrayHasKey('loopress_b', $this->options);
    }
}
