<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Acf;

use Loopress\Acf\AcfController;
use Loopress\Acf\AcfService;
use Loopress\Shared\StaleRevisionException;
use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;
use WP_REST_Request;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class AcfControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private AcfService&MockObject $acfService;
    private AcfController $controller;

    protected function setUp(): void
    {
        parent::setUp();

        $this->acfService = $this->createMock(AcfService::class);
        $this->controller = new AcfController($this->acfService);
    }

    private function invokePrivate(string $method, mixed ...$args): mixed
    {
        $ref = new \ReflectionMethod(AcfController::class, $method);
        return $ref->invoke($this->controller, ...$args);
    }

    // ── typeArg / keyArg ─────────────────────────────────────────────────────

    public function test_type_arg_enumerates_the_four_url_slugs(): void
    {
        $arg = $this->invokePrivate('typeArg');
        $this->assertEqualsCanonicalizing(
            ['field-groups', 'post-types', 'taxonomies', 'options-pages'],
            self::at($arg, 'type', 'enum'),
        );
    }

    public function test_key_arg_validate_callback_rejects_an_empty_string(): void
    {
        $validate = self::at($this->invokePrivate('keyArg'), 'key', 'validate_callback');
        $this->assertIsCallable($validate);
        $this->assertFalse($validate(''));
        $this->assertTrue($validate('group_123'));
    }

    // ── list_objects ─────────────────────────────────────────────────────────

    public function test_list_returns_400_when_acf_is_not_active(): void
    {
        $this->acfService->method('isActive')->willReturn(false);
        $this->acfService->expects($this->never())->method('list');

        $response = $this->controller->list_objects(RestRequest::with(['type' => 'field-groups']));

        $this->assertSame(400, $response->status);
    }

    public function test_list_returns_objects_for_the_resolved_type(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('list')->with('acf-field-group')->willReturn([['key' => 'group_1']]);

        $response = $this->controller->list_objects(RestRequest::with(['type' => 'field-groups']));

        $this->assertSame(200, $response->status);
        $this->assertSame([['key' => 'group_1']], $response->data);
    }

    public function test_list_returns_500_on_runtime_exception(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('list')->willThrowException(new \RuntimeException('ACF PRO required.'));

        $response = $this->controller->list_objects(RestRequest::with(['type' => 'options-pages']));

        $this->assertSame(500, $response->status);
    }

    // ── get_object ───────────────────────────────────────────────────────────

    public function test_get_returns_404_when_object_not_found(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('get')->willReturn(null);

        $response = $this->controller->get_object(RestRequest::with(['type' => 'taxonomies', 'key' => 'taxonomy_missing']));

        $this->assertSame(404, $response->status);
    }

    public function test_get_returns_200_with_the_object(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('get')->with('acf-taxonomy', 'taxonomy_1')->willReturn(['key' => 'taxonomy_1']);

        $response = $this->controller->get_object(RestRequest::with(['type' => 'taxonomies', 'key' => 'taxonomy_1']));

        $this->assertSame(200, $response->status);
        $this->assertSame(['key' => 'taxonomy_1'], $response->data);
    }

    // ── upsert_object ────────────────────────────────────────────────────────

    public function test_upsert_returns_400_when_acf_is_not_active(): void
    {
        $this->acfService->method('isActive')->willReturn(false);
        $this->acfService->expects($this->never())->method('upsert');

        $response = $this->controller->upsert_object(RestRequest::with(['type' => 'post-types']));

        $this->assertSame(400, $response->status);
    }

    public function test_upsert_returns_500_on_runtime_exception_from_service(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('upsert')->willThrowException(new \RuntimeException('Missing key.'));

        $request = RestRequest::with(['type' => 'post-types']);
        $request->set_param('key', 'post_type_1');
        $response = $this->controller->upsert_object($request);

        $this->assertSame(500, $response->status);
    }

    public function test_upsert_returns_200_with_the_upserted_object(): void
    {
        // The lightweight WP_REST_Request stub doesn't separate route params from the JSON
        // body the way the real class does, so this only pins down the resolved post type
        // (the first argument), not the exact body shape passed through as the second.
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->expects($this->once())
            ->method('upsert')
            ->with('acf-post-type', $this->isArray(), null)
            ->willReturn(['key' => 'post_type_1']);

        $request = RestRequest::with(['type' => 'post-types', 'key' => 'post_type_1']);
        $response = $this->controller->upsert_object($request);

        $this->assertSame(200, $response->status);
        $this->assertSame(['key' => 'post_type_1'], $response->data);
    }

    // ── upsert_object: conditional write (#234) ─────────────────────────────

    public function test_upsert_forwards_expected_revision_from_the_request_body(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->expects($this->once())
            ->method('upsert')
            ->with('acf-post-type', $this->isArray(), 'rev-1')
            ->willReturn(['key' => 'post_type_1']);

        $request = RestRequest::with(['type' => 'post-types', 'key' => 'post_type_1', 'expectedRevision' => 'rev-1']);
        $response = $this->controller->upsert_object($request);

        $this->assertSame(200, $response->status);
    }

    public function test_upsert_passes_null_when_no_expected_revision_is_given(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->expects($this->once())
            ->method('upsert')
            ->with('acf-post-type', $this->isArray(), null)
            ->willReturn(['key' => 'post_type_1']);

        $this->controller->upsert_object(RestRequest::with(['type' => 'post-types', 'key' => 'post_type_1']));
        $this->addToAssertionCount(1);
    }

    public function test_upsert_passes_null_when_expected_revision_is_explicitly_null(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->expects($this->once())
            ->method('upsert')
            ->with('acf-post-type', $this->isArray(), null)
            ->willReturn(['key' => 'post_type_1']);

        $this->controller->upsert_object(RestRequest::with([
            'type'             => 'post-types',
            'key'              => 'post_type_1',
            'expectedRevision' => null,
        ]));
        $this->addToAssertionCount(1);
    }

    // Regression coverage (#234): a malformed expectedRevision must be rejected, never silently
    // dropped, a client that (accidentally or otherwise) sent something other than a string
    // would otherwise have the conditional-write precondition disabled entirely instead of
    // getting a clear error, and upsert() would run as if no precondition had been requested.
    public function test_upsert_returns_400_when_expected_revision_is_not_a_string(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->expects($this->never())->method('upsert');

        $response = $this->controller->upsert_object(RestRequest::with([
            'type'             => 'post-types',
            'key'              => 'post_type_1',
            'expectedRevision' => 12_345,
        ]));

        $this->assertSame(400, $response->status);
    }

    public function test_upsert_returns_412_when_the_expected_revision_is_stale(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('upsert')->willThrowException(
            new StaleRevisionException('"post_type_1" changed on WordPress since it was last read.'),
        );

        $response = $this->controller->upsert_object(RestRequest::with([
            'type'             => 'post-types',
            'key'              => 'post_type_1',
            'expectedRevision' => 'stale-revision',
        ]));

        $this->assertSame(412, $response->status);
        $this->assertSame(['error' => '"post_type_1" changed on WordPress since it was last read.'], $response->data);
    }

    // ── normalize_objects ────────────────────────────────────────────────────

    public function test_normalize_returns_200_with_the_normalized_objects(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->expects($this->once())
            ->method('normalize')
            ->with('acf-field-group', [['key' => 'group_1']])
            ->willReturn([['key' => 'group_1', 'active' => true]]);

        $response = $this->controller->normalize_objects(RestRequest::with(['type' => 'field-groups', 'objects' => [['key' => 'group_1']]]));

        $this->assertSame(200, $response->status);
        $this->assertSame([['key' => 'group_1', 'active' => true]], $response->data);
    }

    /** @return array<string, array{mixed}> */
    public static function invalidObjects(): array
    {
        return [
            'missing'      => [null],
            'not a list'   => [['group_1' => ['key' => 'group_1']]],
            'not objects'  => [['group_1']],
        ];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('invalidObjects')]
    public function test_normalize_returns_400_unless_objects_is_a_list_of_objects(mixed $objects): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->expects($this->never())->method('normalize');

        $response = $this->controller->normalize_objects(RestRequest::with(['type' => 'field-groups', 'objects' => $objects]));

        $this->assertSame(400, $response->status);
    }

    public function test_normalize_returns_400_when_acf_is_not_active(): void
    {
        $this->acfService->method('isActive')->willReturn(false);

        $response = $this->controller->normalize_objects(RestRequest::with(['type' => 'field-groups', 'objects' => []]));

        $this->assertSame(400, $response->status);
    }

    // ── delete_object ────────────────────────────────────────────────────────

    public function test_delete_returns_204_on_success(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('delete')->with('acf-taxonomy', 'taxonomy_1')->willReturn(true);

        $response = $this->controller->delete_object(RestRequest::with(['type' => 'taxonomies', 'key' => 'taxonomy_1']));

        $this->assertSame(204, $response->status);
    }

    public function test_delete_returns_404_when_object_not_found(): void
    {
        $this->acfService->method('isActive')->willReturn(true);
        $this->acfService->method('delete')->willReturn(false);

        $response = $this->controller->delete_object(RestRequest::with(['type' => 'taxonomies', 'key' => 'taxonomy_missing']));

        $this->assertSame(404, $response->status);
    }
}
