<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Options;

use Brain\Monkey\Functions;
use Loopress\Options\Exception\ProtectedOptionException;
use Loopress\Options\Exception\ReservedOptionNameException;
use Loopress\Options\OptionsController;
use Loopress\Options\Service\OptionsService;
use Loopress\Shared\StaleRevisionException;
use Loopress\Tests\Stubs\RestRequest;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\MockObject\MockObject;
use WP_Post;

// Mocks shared through setUp(): some tests set expectations on them, the others only stub them.
#[AllowMockObjectsWithoutExpectations]
class OptionsControllerTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private OptionsController $controller;
    private OptionsService&MockObject $optionsService;

    protected function setUp(): void
    {
        parent::setUp();

        $this->optionsService = $this->createMock(OptionsService::class);
        $this->controller     = new OptionsController($this->optionsService);
        Functions\when('is_post_type_hierarchical')->justReturn(true);
        Functions\when('get_page_uri')->alias(static fn (WP_Post $post): string => $post->post_name);
    }

    // ── list ─────────────────────────────────────────────────────────────────

    public function test_list_options_returns_the_service_result(): void
    {
        $this->optionsService->method('listOptionNames')->willReturn([['name' => 'blogname', 'autoload' => 'yes']]);

        $response = $this->controller->list_options();

        $this->assertSame(200, $response->status);
        $this->assertSame([['name' => 'blogname', 'autoload' => 'yes']], $response->data);
    }

    // ── get ──────────────────────────────────────────────────────────────────

    public function test_get_option_returns_404_when_not_found(): void
    {
        $this->optionsService->method('getOption')->willReturn(null);

        $response = $this->controller->get_option(RestRequest::with(['name' => 'missing']));

        $this->assertSame(404, $response->status);
    }

    public function test_get_option_returns_200_with_the_option(): void
    {
        $this->optionsService->method('getOption')->with('blogname')
            ->willReturn(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes', 'revision' => 'rev-1']);

        $response = $this->controller->get_option(RestRequest::with(['name' => 'blogname']));

        $this->assertSame(200, $response->status);
        $this->assertSame(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes', 'revision' => 'rev-1'], $response->data);
    }

    // O8: WordPress hands the raw path segment over, `my%20option` for "my option".
    public function test_option_routes_read_the_name_percent_decoded(): void
    {
        $this->optionsService->method('getOption')->with('my option é')
            ->willReturn(['name' => 'my option é', 'value' => 'x', 'autoload' => 'yes', 'revision' => 'rev-1']);
        $this->optionsService->expects($this->once())->method('updateOption')
            ->with('my option é', 'y', null, null)
            ->willReturn(['name' => 'my option é', 'value' => 'y', 'autoload' => 'yes', 'revision' => 'rev-2']);
        $this->optionsService->expects($this->once())->method('deleteOption')->with('my option é');

        $this->assertSame(200, $this->controller->get_option(RestRequest::with(['name' => 'my%20option%20%C3%A9']))->status);
        $this->assertSame(200, $this->controller->update_option(RestRequest::with(['name' => 'my%20option%20%C3%A9', 'value' => 'y']))->status);
        $this->assertSame(200, $this->controller->delete_option(RestRequest::with(['name' => 'my%20option%20%C3%A9']))->status);
    }

    // US-7: page references declared in the file travel as paths, the stored IDs stay local.
    public function test_get_option_returns_declared_references_as_paths(): void
    {
        Functions\when('get_post')->alias(fn (int $id): WP_Post => $this->page($id, 'checkout'));
        $this->optionsService->method('getOption')
            ->willReturn(['name' => 'edd_settings', 'value' => ['purchase_page' => 7], 'autoload' => 'yes', 'revision' => 'rev-1']);

        $response = $this->controller->get_option(RestRequest::with(['name' => 'edd_settings', 'refs' => '{"purchase_page":"page"}']));

        $this->assertSame(200, $response->status);
        $this->assertSame(['purchase_page' => 'checkout'], self::at($response->data, 'value'));
        $this->assertSame('rev-1', self::at($response->data, 'revision'));
    }

    public function test_get_option_returns_400_for_malformed_refs(): void
    {
        $this->optionsService->expects($this->never())->method('getOption');

        $response = $this->controller->get_option(RestRequest::with(['name' => 'edd_settings', 'refs' => 'not json']));

        $this->assertSame(400, $response->status);
    }

    // ── update ───────────────────────────────────────────────────────────────

    public function test_update_option_returns_400_when_the_body_has_no_value(): void
    {
        $this->optionsService->expects($this->never())->method('updateOption');

        $response = $this->controller->update_option(RestRequest::with(['name' => 'blogname']));

        $this->assertSame(400, $response->status);
    }

    // Regression coverage: get_json_params() returns whatever json_decode() produced for the raw
    // request body, a bare `null` included (an empty body, or a literal "null" body); this must
    // still resolve to the same clean 400, not an uncaught TypeError from array_key_exists().
    public function test_update_option_returns_400_when_the_json_body_is_null(): void
    {
        $this->optionsService->expects($this->never())->method('updateOption');

        $request = RestRequest::with(['name' => 'blogname']);
        $request->set_json_params(null);

        $response = $this->controller->update_option($request);

        $this->assertSame(400, $response->status);
    }

    public function test_update_option_returns_200_with_the_updated_option(): void
    {
        $this->optionsService->expects($this->once())
            ->method('updateOption')
            ->with('blogname', 'Hello', 'yes', null)
            ->willReturn(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes', 'revision' => 'rev-1']);

        $response = $this->controller->update_option(RestRequest::with([
            'name'     => 'blogname',
            'value'    => 'Hello',
            'autoload' => 'yes',
        ]));

        $this->assertSame(200, $response->status);
        $this->assertSame(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes', 'revision' => 'rev-1'], $response->data);
    }

    public function test_update_option_writes_ids_and_returns_paths_for_declared_references(): void
    {
        Functions\when('get_page_by_path')->justReturn($this->page(41, 'checkout'));
        Functions\when('get_post')->alias(fn (int $id): WP_Post => $this->page($id, 'checkout'));
        $this->optionsService->expects($this->once())
            ->method('updateOption')
            ->with('edd_settings', ['purchase_page' => 41], null, null)
            ->willReturn(['name' => 'edd_settings', 'value' => ['purchase_page' => 41], 'autoload' => 'yes', 'revision' => 'rev-2']);

        $response = $this->controller->update_option(RestRequest::with([
            'name'  => 'edd_settings',
            'value' => ['purchase_page' => 'checkout'],
            'refs'  => ['purchase_page' => 'page'],
        ]));

        $this->assertSame(200, $response->status);
        $this->assertSame(['purchase_page' => 'checkout'], self::at($response->data, 'value'));
    }

    public function test_update_option_returns_422_when_a_reference_does_not_resolve(): void
    {
        Functions\when('get_page_by_path')->justReturn(null);
        Functions\when('get_posts')->justReturn([]);
        $this->optionsService->expects($this->never())->method('updateOption');

        $response = $this->controller->update_option(RestRequest::with([
            'name'  => 'edd_settings',
            'value' => ['purchase_page' => 'ghost'],
            'refs'  => ['purchase_page' => 'page'],
        ]));

        $this->assertSame(422, $response->status);
    }

    // Regression coverage: a name already owned by `plugin`/`theme` must surface as a client-
    // actionable 409, not the generic 500 the catch-all would otherwise assign.
    public function test_update_option_returns_409_for_a_reserved_name(): void
    {
        $this->optionsService->method('updateOption')->willThrowException(
            new ReservedOptionNameException('"active_plugins" is managed by another Loopress resource.'),
        );

        $response = $this->controller->update_option(RestRequest::with(['name' => 'active_plugins', 'value' => []]));

        $this->assertSame(409, $response->status);
    }

    // ── update: conditional write (#234) ────────────────────────────────────

    public function test_update_option_forwards_expected_revision_from_the_request_body(): void
    {
        $this->optionsService->expects($this->once())
            ->method('updateOption')
            ->with('blogname', 'Hello', 'yes', 'rev-1')
            ->willReturn(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes', 'revision' => 'rev-2']);

        $response = $this->controller->update_option(RestRequest::with([
            'name'             => 'blogname',
            'value'            => 'Hello',
            'autoload'         => 'yes',
            'expectedRevision' => 'rev-1',
        ]));

        $this->assertSame(200, $response->status);
    }

    public function test_update_option_passes_null_when_no_expected_revision_is_given(): void
    {
        $this->optionsService->expects($this->once())
            ->method('updateOption')
            ->with('blogname', 'Hello', 'yes', null)
            ->willReturn(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes', 'revision' => 'rev-1']);

        $this->controller->update_option(RestRequest::with(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes']));
        $this->addToAssertionCount(1);
    }

    public function test_update_option_passes_null_when_expected_revision_is_explicitly_null(): void
    {
        $this->optionsService->expects($this->once())
            ->method('updateOption')
            ->with('blogname', 'Hello', 'yes', null)
            ->willReturn(['name' => 'blogname', 'value' => 'Hello', 'autoload' => 'yes', 'revision' => 'rev-1']);

        $this->controller->update_option(RestRequest::with([
            'name'             => 'blogname',
            'value'            => 'Hello',
            'autoload'         => 'yes',
            'expectedRevision' => null,
        ]));
        $this->addToAssertionCount(1);
    }

    // Regression coverage (#234): a malformed expectedRevision must be rejected, never silently
    // dropped, a client that (accidentally or otherwise) sent something other than a string would
    // otherwise have the conditional-write precondition disabled entirely instead of getting a
    // clear error, and updateOption() would run as if no precondition had been requested.
    public function test_update_option_returns_400_when_expected_revision_is_not_a_string(): void
    {
        $this->optionsService->expects($this->never())->method('updateOption');

        $response = $this->controller->update_option(RestRequest::with([
            'name'             => 'blogname',
            'value'            => 'Hello',
            'expectedRevision' => 12_345,
        ]));

        $this->assertSame(400, $response->status);
    }

    public function test_update_option_returns_412_when_the_expected_revision_is_stale(): void
    {
        $this->optionsService->method('updateOption')->willThrowException(
            new StaleRevisionException('"blogname" changed on WordPress since it was last read.'),
        );

        $response = $this->controller->update_option(RestRequest::with([
            'name'             => 'blogname',
            'value'            => 'Hello',
            'expectedRevision' => 'stale-revision',
        ]));

        $this->assertSame(412, $response->status);
        $this->assertSame(['error' => '"blogname" changed on WordPress since it was last read.'], $response->data);
    }

    // ── delete ───────────────────────────────────────────────────────────────

    public function test_delete_option_returns_404_when_not_found(): void
    {
        $this->optionsService->method('getOption')->willReturn(null);
        $this->optionsService->expects($this->never())->method('deleteOption');

        $response = $this->controller->delete_option(RestRequest::with(['name' => 'missing']));

        $this->assertSame(404, $response->status);
    }

    public function test_delete_option_returns_200_when_deleted(): void
    {
        $this->optionsService->method('getOption')->willReturn(['name' => 'my_option', 'value' => 1, 'autoload' => 'yes', 'revision' => 'rev-1']);
        $this->optionsService->expects($this->once())->method('deleteOption')->with('my_option');

        $response = $this->controller->delete_option(RestRequest::with(['name' => 'my_option']));

        $this->assertSame(200, $response->status);
        $this->assertSame(['name' => 'my_option', 'deleted' => true], $response->data);
    }

    public function test_delete_option_returns_409_for_a_reserved_name(): void
    {
        $this->optionsService->method('getOption')->willReturn(['name' => 'template', 'value' => 'x', 'autoload' => 'yes', 'revision' => 'rev-1']);
        $this->optionsService->method('deleteOption')->willThrowException(
            new ReservedOptionNameException('"template" is managed by another Loopress resource.'),
        );

        $response = $this->controller->delete_option(RestRequest::with(['name' => 'template']));

        $this->assertSame(409, $response->status);
    }

    // ── protected option (F10/F11) ─────────────────────────────────────────

    public function test_get_option_returns_403_for_a_secret_looking_name(): void
    {
        $this->optionsService->method('getOption')->willThrowException(
            new ProtectedOptionException('"some_api_key" looks like a stored secret.'),
        );

        $response = $this->controller->get_option(RestRequest::with(['name' => 'some_api_key']));

        $this->assertSame(403, $response->status);
    }

    public function test_update_option_returns_403_for_a_protected_core_option(): void
    {
        $this->optionsService->method('updateOption')->willThrowException(
            new ProtectedOptionException('"default_role" is a protected option.'),
        );

        $response = $this->controller->update_option(RestRequest::with(['name' => 'default_role', 'value' => 'administrator']));

        $this->assertSame(403, $response->status);
    }

    private function page(int $id, string $slug): WP_Post
    {
        return new WP_Post((object) [
            'ID'        => $id,
            'post_name' => $slug,
            'post_type' => 'page',
        ]);
    }
}
