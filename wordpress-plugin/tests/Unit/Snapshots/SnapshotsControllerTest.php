<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Snapshots;

use Brain\Monkey\Functions;
use Loopress\Snapshots\SnapshotStore;
use Loopress\Snapshots\SnapshotTooLargeException;
use Loopress\Snapshots\SnapshotsController;
use Loopress\Tests\Stubs\FakeLockWpdb;
use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class SnapshotsControllerTest extends BrainMonkeyTestCase
{
    private SnapshotStore&MockObject $store;
    private SnapshotsController $controller;
    private FakeLockWpdb $wpdb;

    protected function setUp(): void
    {
        parent::setUp();
        $this->store      = $this->createMock(SnapshotStore::class);
        $this->controller = new SnapshotsController($this->store);
        $this->wpdb       = new FakeLockWpdb();
        $GLOBALS['wpdb']  = $this->wpdb;
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('is_multisite')->justReturn(false);
    }

    protected function tearDown(): void
    {
        unset($GLOBALS['wpdb']);
        parent::tearDown();
    }

    public function test_stores_a_snapshot_under_the_lock_and_releases_it(): void
    {
        $this->store->expects($this->once())->method('add')->with('acf', ['a' => 1], ['a' => 2], null, true)->willReturn(['id' => 4, 'resource' => 'acf', 'createdAt' => 'now']);

        $response = $this->controller->store($this->request(['resource' => 'acf', 'before' => ['a' => 1], 'after' => ['a' => 2]]));

        $this->assertSame(201, $response->status);
        $this->assertSame([
            "SELECT GET_LOCK('wp_loopress_snapshots_write', 10)",
            "SELECT RELEASE_LOCK('wp_loopress_snapshots_write')",
        ], $this->wpdb->queries);
    }

    public function test_answers_503_without_writing_when_the_lock_is_held(): void
    {
        $this->wpdb->lockResult = '0';
        $this->store->expects($this->never())->method('add');

        $this->assertSame(503, $this->controller->store($this->request(['resource' => 'acf', 'before' => [], 'after' => []]))->status);
    }

    public function test_rejects_a_body_without_before_and_after_objects(): void
    {
        $this->store->expects($this->never())->method('add');

        $this->assertSame(400, $this->controller->store($this->request(['resource' => 'acf', 'before' => [], 'after' => 'x']))->status);
    }

    public function test_answers_413_for_a_snapshot_over_the_cap(): void
    {
        $this->store->method('add')->willThrowException(new SnapshotTooLargeException(2_000_000));

        $response = $this->controller->store($this->request(['resource' => 'option:push', 'before' => [], 'after' => []]));

        $this->assertSame(413, $response->status);
        $this->assertCount(2, $this->wpdb->queries);
        $this->assertStringStartsWith('SELECT RELEASE_LOCK', $this->wpdb->queries[1]);
    }

    public function test_answers_500_when_the_store_fails(): void
    {
        $this->store->method('add')->willThrowException(new \RuntimeException('The snapshot could not be stored'));
        $this->store->method('clear')->willThrowException(new \RuntimeException('The snapshots could not be deleted'));

        $this->assertSame(500, $this->controller->store($this->request(['resource' => 'acf', 'before' => [], 'after' => []]))->status);
        $this->assertSame(500, $this->controller->clear(RestRequest::with([]))->status);
    }

    public function test_shows_404_for_an_unknown_snapshot(): void
    {
        $this->store->method('find')->with(9)->willReturn(null);

        $this->assertSame(404, $this->controller->show(RestRequest::with(['id' => '9']))->status);
    }

    public function test_lists_and_clears_by_resource(): void
    {
        $this->store->expects($this->once())->method('list')->with('acf')->willReturn([]);
        $this->store->expects($this->once())->method('clear')->with(null)->willReturn(3);

        $this->assertSame(200, $this->controller->list(RestRequest::with(['resource' => 'acf']))->status);
        $this->assertSame(['deleted' => 3], $this->controller->clear(RestRequest::with([]))->data);
    }

    public function test_says_since_when_the_last_push_of_a_resource_has_no_snapshot(): void
    {
        $this->store->method('list')->willReturn([]);
        $this->store->method('missingSince')->with('acf')->willReturn('2026-12-31 10:00:00');

        $this->assertSame(['snapshots' => [], 'missingSince' => '2026-12-31 10:00:00'], $this->controller->list(RestRequest::with(['resource' => 'acf']))->data);
        $this->assertSame(['snapshots' => []], $this->controller->list(RestRequest::with([]))->data);
    }

    public function test_clears_only_the_resource_asked_for(): void
    {
        $this->store->expects($this->once())->method('clear')->with('acf')->willReturn(1);

        $this->assertSame(['deleted' => 1], $this->controller->clear(RestRequest::with(['resource' => 'acf']))->data);
    }

    /** @param array<string, mixed> $body */
    private function request(array $body): \WP_REST_Request
    {
        $request = RestRequest::with(['resource' => $body['resource']]);
        $request->set_json_params($body);

        return $request;
    }

    public function test_answers_with_what_the_store_holds(): void
    {
        $snapshot = ['id' => 9, 'resource' => 'acf', 'createdAt' => 'now', 'before' => ['a' => 1], 'after' => [], 'payload' => null];
        $summary  = ['id' => 9, 'resource' => 'acf', 'createdAt' => 'now'];
        $this->store->method('find')->with(9)->willReturn($snapshot + ['byCodeAuthor' => false]);
        $this->store->method('list')->with(null)->willReturn([$summary]);
        $this->store->method('clear')->willReturn(2);

        $shown = $this->controller->show(RestRequest::with(['id' => '9']));
        $this->assertSame([200, $snapshot], [$shown->status, $shown->data]);

        $listed = $this->controller->list(RestRequest::with([]));
        $this->assertSame([200, ['snapshots' => [$summary]]], [$listed->status, $listed->data]);

        $this->assertSame(200, $this->controller->clear(RestRequest::with([]))->status);
    }

    public function test_records_a_snapshot_the_cli_could_not_upload_without_the_lock(): void
    {
        $this->store->expects($this->once())->method('recordMissing')->with('acf');
        $this->store->expects($this->never())->method('add');

        $response = $this->controller->store($this->request(['resource' => 'acf', 'missing' => true]));

        $this->assertSame(200, $response->status);
        $this->assertSame([], $this->wpdb->queries);
    }

    public function test_a_payload_is_stored_with_the_states_and_must_be_an_object(): void
    {
        $this->store->expects($this->once())->method('add')->with('acf', [], [], ['css' => 'x'], true)->willReturn(['id' => 1, 'resource' => 'acf', 'createdAt' => 'now']);

        $this->assertSame(201, $this->controller->store($this->request(['resource' => 'acf', 'before' => [], 'after' => [], 'payload' => ['css' => 'x']]))->status);

        $refused = $this->controller->store($this->request(['resource' => 'acf', 'before' => [], 'after' => [], 'payload' => 'text']));
        $this->assertSame(400, $refused->status);
        $this->assertSame(['error' => 'before and after (objects) are required, payload must be an object'], $refused->data);
    }

    public function test_on_a_network_only_a_super_admin_stores_or_reads_a_snapshot_of_code(): void
    {
        $superAdmin = false;
        Functions\when('current_user_can')->justReturn(true);
        Functions\when('is_multisite')->justReturn(true);
        Functions\when('is_super_admin')->alias(static function () use (&$superAdmin): bool {
            return $superAdmin;
        });
        $code   = ['id' => 9, 'resource' => 'theme-template', 'createdAt' => 'now', 'before' => [], 'after' => [], 'payload' => ['serverFiles' => []]];
        $option = ['id' => 8, 'resource' => 'option', 'createdAt' => 'now', 'before' => [], 'after' => [], 'payload' => null];
        $this->store->method('find')->willReturnMap([[9, $code + ['byCodeAuthor' => true]], [8, $option + ['byCodeAuthor' => false]]]);
        $this->store->expects($this->once())->method('add')->willReturn(['id' => 10, 'resource' => 'hook', 'createdAt' => 'now']);

        $read = $this->controller->show(RestRequest::with(['id' => '9']));
        $this->assertSame(403, $read->status);
        $this->assertStringContainsString('only a super admin', json_encode($read->data, JSON_THROW_ON_ERROR));
        $this->assertSame(403, $this->controller->store($this->request(['resource' => 'hook', 'before' => [], 'after' => []]))->status);
        $this->assertSame(200, $this->controller->show(RestRequest::with(['id' => '8']))->status);

        $superAdmin = true;
        $this->assertSame([200, $code], [$this->controller->show(RestRequest::with(['id' => '9']))->status, $this->controller->show(RestRequest::with(['id' => '9']))->data]);
        $this->assertSame(201, $this->controller->store($this->request(['resource' => 'hook', 'before' => [], 'after' => []]))->status);
    }

    public function test_a_held_lock_tells_the_caller_to_retry(): void
    {
        $this->wpdb->lockResult = '0';

        $response = $this->controller->clear(RestRequest::with([]));

        $this->assertSame(503, $response->status);
        $this->assertSame(['error' => 'Another snapshot is still being written on this site. Try again in a moment.'], $response->data);
    }

    public function test_on_a_network_never_gives_back_code_no_super_admin_is_known_to_have_saved(): void
    {
        Functions\when('is_super_admin')->justReturn(true);
        $snapshot = ['id' => 9, 'resource' => 'hook', 'createdAt' => 'now', 'before' => [], 'after' => [], 'payload' => null];
        $this->store->method('find')->willReturn($snapshot + ['byCodeAuthor' => false]);

        $this->assertSame([200, $snapshot], [$this->controller->show(RestRequest::with(['id' => '9']))->status, $this->controller->show(RestRequest::with(['id' => '9']))->data]);

        Functions\when('is_multisite')->justReturn(true);
        $refused = $this->controller->show(RestRequest::with(['id' => '9']));
        $this->assertSame([403, ['error' => 'Nothing tells that a super admin saved this snapshot of code, so it cannot be restored on a multisite network. Delete the snapshots of this resource with rollback --clear.']], [$refused->status, $refused->data]);
    }

    public function test_on_a_network_a_resource_it_does_not_know_counts_as_code(): void
    {
        Functions\when('is_multisite')->justReturn(true);
        Functions\when('is_super_admin')->justReturn(false);
        $this->store->expects($this->once())->method('add')->with('option', [], [], null, false)->willReturn(['id' => 1, 'resource' => 'option', 'createdAt' => 'now']);

        $this->assertSame(403, $this->controller->store($this->request(['resource' => 'plugin', 'before' => [], 'after' => []]))->status);
        $this->assertSame(403, $this->controller->store($this->request(['resource' => 'added-later', 'before' => [], 'after' => []]))->status);
        $this->assertSame(201, $this->controller->store($this->request(['resource' => 'option', 'before' => [], 'after' => []]))->status);
    }
}
