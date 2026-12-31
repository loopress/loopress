<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Snapshots;

use Brain\Monkey\Functions;
use Loopress\Snapshots\SnapshotStore;
use Loopress\Snapshots\SnapshotStoreException;
use Loopress\Snapshots\SnapshotTooLargeException;
use Loopress\Tests\Stubs\FakeSnapshotsWpdb;
use Loopress\Tests\Unit\BrainMonkeyTestCase;

class SnapshotStoreTest extends BrainMonkeyTestCase
{
    private FakeSnapshotsWpdb $wpdb;
    private SnapshotStore $store;
    private string $home = 'https://site.test';
    /** @var array<string, mixed> */
    private array $options = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->wpdb      = new FakeSnapshotsWpdb();
        $GLOBALS['wpdb'] = $this->wpdb;
        $this->store     = new SnapshotStore();

        $this->options = ['loopress_snapshots_db_version' => SnapshotStore::DB_VERSION];
        Functions\when('get_option')->alias(fn(string $name, mixed $fallback = false): mixed => $this->options[$name] ?? $fallback);
        Functions\when('update_option')->alias(function (string $name, mixed $value): bool {
            $this->options[$name] = $value;

            return true;
        });
        Functions\when('home_url')->alias(fn(): string => $this->home);
        Functions\when('wp_json_encode')->alias(static fn(mixed $value): string|false => json_encode($value));
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['wpdb']);
        parent::tearDown();
    }

    public function test_stores_and_reads_back_a_snapshot(): void
    {
        $saved = $this->store->add('option:push', ['a' => 1], ['a' => 2], ['css' => 'x'], true);

        $this->assertSame(1, $saved['id']);
        $this->assertSame(
            ['id' => 1, 'resource' => 'option:push', 'createdAt' => $saved['createdAt'], 'before' => ['a' => 1], 'after' => ['a' => 2], 'payload' => ['css' => 'x'], 'byCodeAuthor' => true],
            $this->store->find(1),
        );
    }

    public function test_keeps_object_members_named_by_a_number(): void
    {
        $this->store->add('option:push', [123 => 'old'], [123 => 'new'], null, false);

        $found = $this->store->find(1);

        $this->assertNotNull($found);
        $this->assertSame([123 => 'old'], $found['before']);
        $this->assertSame([123 => 'new'], $found['after']);
    }

    public function test_a_row_saved_before_the_author_was_recorded_is_not_by_a_code_author(): void
    {
        $this->store->add('theme-template', [], [], ['serverFiles' => []], false);
        $this->store->add('theme-template', [], [], ['serverFiles' => []], true);
        unset($this->wpdb->rows[1]['by_code_author']);

        $this->assertSame([false, false], array_map(fn(int $id): ?bool => $this->store->find($id)['byCodeAuthor'] ?? null, [1, 2]));
    }

    public function test_reports_a_row_the_database_refused(): void
    {
        $this->wpdb->refuseInserts = true;

        $this->expectException(\RuntimeException::class);

        $this->store->add('acf', [], [], null, false);
    }

    public function test_keeps_only_the_last_ten_per_resource(): void
    {
        for ($i = 0; $i < 12; ++$i) {
            $this->store->add('acf', ['n' => $i], [], null, false);
        }
        $this->store->add('menu', [], [], null, false);

        $acf = $this->store->list('acf');

        $this->assertCount(10, $acf);
        $this->assertSame(12, $acf[0]['id']);
        $this->assertSame(3, $acf[9]['id']);
        $this->assertCount(1, $this->store->list('menu'));
        $this->assertCount(11, $this->store->list(null));
    }

    public function test_refuses_a_snapshot_over_the_size_cap(): void
    {
        $this->expectException(SnapshotTooLargeException::class);

        $this->store->add('option:push', ['big' => str_repeat('x', SnapshotStore::MAX_BYTES)], [], null, false);
    }

    public function test_remembers_a_push_too_large_to_store_until_the_next_one_is_stored(): void
    {
        $this->store->add('acf', ['n' => 1], [], null, false);
        $this->assertNull($this->store->missingSince('acf'));

        try {
            $this->store->add('acf', ['big' => str_repeat('x', SnapshotStore::MAX_BYTES)], [], null, false);
            $this->fail('A snapshot over the cap was stored');
        } catch (SnapshotTooLargeException) {
            $this->assertCount(1, $this->store->list('acf'));
        }
        $this->assertNotNull($this->store->missingSince('acf'));
        $this->assertNull($this->store->missingSince('menu'));

        $this->home = 'https://clone.test';
        $this->assertNull($this->store->missingSince('acf'));
        $this->home = 'https://site.test';

        $this->store->add('acf', ['n' => 2], [], null, false);
        $this->assertNull($this->store->missingSince('acf'));
    }

    public function test_keeps_the_marker_of_a_resource_with_a_numeric_name(): void
    {
        $this->store->recordMissing('123');
        $this->store->recordMissing('acf');

        $this->assertNotNull($this->store->missingSince('123'));

        $this->store->add('123', [], [], null, false);
        $this->assertNull($this->store->missingSince('123'));
        $this->assertNotNull($this->store->missingSince('acf'));
    }

    public function test_a_row_taken_on_another_url_is_never_listed_read_or_cleared(): void
    {
        $this->store->add('acf', [], [], null, false);
        $this->home = 'https://clone.test';

        $this->assertSame([], $this->store->list('acf'));
        $this->assertNull($this->store->find(1));
        $this->assertSame(0, $this->store->clear(null));

        $this->home = 'https://site.test';
        $this->assertCount(1, $this->store->list('acf'));
    }

    public function test_clears_one_resource_or_everything(): void
    {
        $this->store->add('acf', [], [], null, false);
        $this->store->add('menu', [], [], null, false);

        $this->assertSame(1, $this->store->clear('acf'));
        $this->assertSame([], $this->store->list('acf'));
        $this->assertCount(1, $this->store->list('menu'));
        $this->assertSame(1, $this->store->clear(null));
    }

    public function test_a_marker_the_database_refuses_is_an_error(): void
    {
        Functions\when('update_option')->justReturn(false);

        $this->expectException(SnapshotStoreException::class);
        $this->store->recordMissing('acf');
    }

    public function test_leaves_the_schema_alone_when_it_is_current(): void
    {
        Functions\expect('update_option')->never();

        $this->store->add('acf', [], [], null, false);
        $this->addToAssertionCount(1);
    }

    public function test_lists_what_each_snapshot_is_and_when_it_was_taken(): void
    {
        $acf  = $this->store->add('acf', [], [], null, false);
        $menu = $this->store->add('menu', [], [], null, false);

        $this->assertSame([$menu, $acf], $this->store->list(null));
        $this->assertSame(['wp_loopress_snapshots'], array_values(array_unique($this->wpdb->tables)));
    }

    public function test_the_size_cap_counts_the_before_after_and_payload_together(): void
    {
        $sized = static fn(int $bytes): array => ['k' => str_repeat('x', $bytes - strlen('{"k":""}'))];
        $half  = intdiv(SnapshotStore::MAX_BYTES, 2);

        $this->store->add('acf', $sized($half), $sized($half - 100), $sized(100), false);
        $this->assertCount(1, $this->store->list('acf'), 'exactly at the cap is stored');

        try {
            $this->store->add('acf', $sized($half), $sized($half - 100), $sized(101), false);
            $this->fail('Expected the snapshot to be refused');
        } catch (SnapshotTooLargeException $e) {
            $this->assertSame(SnapshotStore::MAX_BYTES + 1, $e->size);
        }
        $this->assertCount(1, $this->store->list('acf'));
    }

    // The plugin updates in place with no activation hook: whichever call comes first must find
    // the schema checked.
    public function test_every_entry_point_checks_the_schema_first(): void
    {
        /** @var \ArrayObject<int, string> $asked */
        $asked = new \ArrayObject();
        Functions\when('get_option')->alias(static function (string $name) use ($asked): string {
            $asked->append($name);
            return SnapshotStore::DB_VERSION;
        });

        $calls = [
            fn(): array => $this->store->add('acf', [], [], null, false),
            fn(): array => $this->store->list(null),
            fn(): ?array => $this->store->find(1),
            fn(): int => $this->store->clear(null),
        ];
        foreach ($calls as $i => $call) {
            $asked->exchangeArray([]);
            $call();
            $this->assertSame(SnapshotStore::DB_VERSION_OPTION, $asked->getArrayCopy()[0] ?? null, "call {$i}");
            $this->assertCount(1, array_keys($asked->getArrayCopy(), SnapshotStore::DB_VERSION_OPTION, true), "call {$i}");
        }
    }
}
