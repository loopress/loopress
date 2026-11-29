<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Snapshots;

use Brain\Monkey;
use Brain\Monkey\Functions;
use Loopress\Snapshots\SnapshotStore;
use Loopress\Snapshots\SnapshotTooLargeException;
use Loopress\Tests\Stubs\FakeSnapshotsWpdb;
use PHPUnit\Framework\TestCase;

class SnapshotStoreTest extends TestCase
{
    private FakeSnapshotsWpdb $wpdb;
    private SnapshotStore $store;
    private string $home = 'https://site.test';

    protected function setUp(): void
    {
        parent::setUp();
        Monkey\setUp();
        $this->wpdb      = new FakeSnapshotsWpdb();
        $GLOBALS['wpdb'] = $this->wpdb;
        $this->store     = new SnapshotStore();

        Functions\when('get_option')->justReturn(SnapshotStore::DB_VERSION);
        Functions\when('home_url')->alias(fn(): string => $this->home);
        Functions\when('wp_json_encode')->alias(static fn(mixed $value): string|false => json_encode($value));
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['wpdb']);
        Monkey\tearDown();
        parent::tearDown();
    }

    public function test_stores_and_reads_back_a_snapshot(): void
    {
        $saved = $this->store->add('option:push', ['a' => 1], ['a' => 2], ['css' => 'x']);

        $this->assertSame(1, $saved['id']);
        $this->assertSame(
            ['id' => 1, 'resource' => 'option:push', 'createdAt' => $saved['createdAt'], 'before' => ['a' => 1], 'after' => ['a' => 2], 'payload' => ['css' => 'x']],
            $this->store->find(1),
        );
    }

    public function test_keeps_object_members_named_by_a_number(): void
    {
        $this->store->add('option:push', [123 => 'old'], [123 => 'new'], null);

        $found = $this->store->find(1);

        $this->assertNotNull($found);
        $this->assertSame([123 => 'old'], $found['before']);
        $this->assertSame([123 => 'new'], $found['after']);
    }

    public function test_reports_a_row_the_database_refused(): void
    {
        $this->wpdb->refuseInserts = true;

        $this->expectException(\RuntimeException::class);

        $this->store->add('acf', [], [], null);
    }

    public function test_keeps_only_the_last_ten_per_resource(): void
    {
        for ($i = 0; $i < 12; ++$i) {
            $this->store->add('acf', ['n' => $i], [], null);
        }
        $this->store->add('menu', [], [], null);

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

        $this->store->add('option:push', ['big' => str_repeat('x', SnapshotStore::MAX_BYTES)], [], null);
    }

    public function test_a_row_taken_on_another_url_is_never_listed_read_or_cleared(): void
    {
        $this->store->add('acf', [], [], null);
        $this->home = 'https://clone.test';

        $this->assertSame([], $this->store->list('acf'));
        $this->assertNull($this->store->find(1));
        $this->assertSame(0, $this->store->clear(null));

        $this->home = 'https://site.test';
        $this->assertCount(1, $this->store->list('acf'));
    }

    public function test_clears_one_resource_or_everything(): void
    {
        $this->store->add('acf', [], [], null);
        $this->store->add('menu', [], [], null);

        $this->assertSame(1, $this->store->clear('acf'));
        $this->assertSame([], $this->store->list('acf'));
        $this->assertCount(1, $this->store->list('menu'));
        $this->assertSame(1, $this->store->clear(null));
    }

    public function test_leaves_the_schema_alone_when_it_is_current(): void
    {
        Functions\expect('update_option')->never();

        $this->store->add('acf', [], [], null);
        $this->addToAssertionCount(1);
    }
}
