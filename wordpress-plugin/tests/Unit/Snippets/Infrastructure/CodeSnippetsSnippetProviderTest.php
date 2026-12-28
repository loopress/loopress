<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Snippets\Infrastructure;

use Brain\Monkey\Functions;
use Loopress\Snippets\Contract\SnippetData;
use Loopress\Snippets\Contract\SnippetType;
use Loopress\Snippets\Infrastructure\CodeSnippetsSnippetProvider;
use Loopress\Snippets\SnippetProviderRequestException;
use Loopress\Snippets\UnsupportedLocationException;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use WP_REST_Request;
use WP_REST_Response;

class CodeSnippetsSnippetProviderTest extends BrainMonkeyTestCase
{
    private CodeSnippetsSnippetProvider $provider;

    protected function setUp(): void
    {
        parent::setUp();
        $this->provider = new CodeSnippetsSnippetProvider();
    }

    public function test_is_not_active_when_code_snippets_plugin_class_is_missing(): void
    {
        $this->assertFalse($this->provider->isActive());
    }

    // ── getSnippets ───────────────────────────────────────────────────────────

    public function test_get_snippets_dispatches_a_get_request_and_normalizes_the_list(): void
    {
        Functions\when('rest_do_request')->alias(function (WP_REST_Request $request): \WP_REST_Response {
            $this->assertSame('/code-snippets/v1/snippets', $request->get_route());

            return new WP_REST_Response([
                ['active' => true, 'code' => 'echo 1;', 'desc' => 'A snippet', 'id' => 1, 'name' => 'One', 'priority' => 5, 'scope' => 'global', 'tags' => ['php']],
            ], 200);
        });
        Functions\when('Code_Snippets\get_snippets')->justReturn([]);

        $result = $this->provider->getSnippets();

        $this->assertCount(1, $result);
        $this->assertSame(1, $result[0]->id);
        $this->assertSame('One', $result[0]->name);
        $this->assertSame('A snippet', $result[0]->description);
        $this->assertSame(SnippetType::Php, $result[0]->type);
        $this->assertSame('everywhere', $result[0]->location);
        $this->assertSame(5, $result[0]->priority);
        $this->assertSame(['php'], $result[0]->tags);
    }

    public function test_get_snippets_excludes_trashed_snippets(): void
    {
        Functions\when('rest_do_request')->alias(fn(): \WP_REST_Response => new WP_REST_Response([
            ['active' => false, 'code' => '', 'desc' => '', 'id' => 1, 'name' => 'Kept', 'scope' => 'global', 'tags' => []],
            ['active' => false, 'code' => '', 'desc' => '', 'id' => 2, 'name' => 'Trashed', 'scope' => 'global', 'tags' => []],
        ], 200));
        Functions\when('Code_Snippets\get_snippets')->alias(function (array $ids): array {
            $this->assertSame([1, 2], $ids);

            return [
                $this->fakeSnippet(1, false),
                $this->fakeSnippet(2, true),
            ];
        });

        $result = $this->provider->getSnippets();

        $this->assertCount(1, $result);
        $this->assertSame(1, $result[0]->id);
    }

    public function test_get_snippets_throws_a_provider_request_exception_when_the_dispatch_fails(): void
    {
        Functions\when('rest_do_request')->alias(fn(): \WP_REST_Response => new WP_REST_Response(
            new \WP_Error('rest_no_route', 'No route was found matching the URL and request method.'),
            404,
        ));

        $this->expectException(SnippetProviderRequestException::class);

        $this->provider->getSnippets();
    }

    // ── getSnippet ────────────────────────────────────────────────────────────

    public function test_get_snippet_dispatches_a_get_request_for_the_given_id(): void
    {
        Functions\when('Code_Snippets\get_snippet')->justReturn($this->fakeSnippet(7, false));
        Functions\when('rest_do_request')->alias(function (WP_REST_Request $request): \WP_REST_Response {
            $this->assertSame('/code-snippets/v1/snippets/7', $request->get_route());

            return new WP_REST_Response(['active' => false, 'code' => '', 'id' => 7, 'name' => 'Seven', 'scope' => 'admin-css'], 200);
        });

        $result = $this->provider->getSnippet(7);
        $this->assertNotNull($result);

        $this->assertSame(7, $result->id);
        $this->assertSame(SnippetType::Css, $result->type);
        $this->assertSame('admin', $result->location);
    }

    public function test_get_snippet_returns_null_when_the_request_errors(): void
    {
        Functions\when('Code_Snippets\get_snippet')->justReturn($this->fakeSnippet(999, false));
        Functions\when('rest_do_request')->justReturn(new WP_REST_Response(new \WP_Error('not_found', 'Snippet not found.'), 404));

        $this->assertNull($this->provider->getSnippet(999));
    }

    public function test_get_snippet_returns_null_when_the_snippet_is_trashed(): void
    {
        Functions\when('Code_Snippets\get_snippet')->justReturn($this->fakeSnippet(999, true));
        // If this reaches rest_do_request at all, the trash check didn't short-circuit.
        Functions\when('rest_do_request')->alias(function (): void {
            $this->fail('rest_do_request should not be called for a trashed snippet.');
        });

        $this->assertNull($this->provider->getSnippet(999));
    }

    private function fakeSnippet(int $id, bool $trashed): object
    {
        return new readonly class($id, $trashed) {
            public function __construct(public int $id, public bool $trashed) {}
        };
    }

    // ── createSnippet ─────────────────────────────────────────────────────────

    public function test_create_snippet_sends_the_translated_payload_and_normalizes_the_response(): void
    {
        Functions\when('rest_do_request')->alias(function (WP_REST_Request $request): \WP_REST_Response {
            $this->assertSame('/code-snippets/v1/snippets', $request->get_route());
            $this->assertSame('New', $request->get_param('name'));
            $this->assertSame('A description', $request->get_param('desc'));
            $this->assertSame('front-end', $request->get_param('scope'));

            return new WP_REST_Response(['active' => true, 'code' => 'echo 1;', 'desc' => 'A description', 'id' => 10, 'name' => 'New', 'scope' => 'front-end'], 201);
        });

        $result = $this->provider->createSnippet(new SnippetData(
            name: 'New',
            code: 'echo 1;',
            type: SnippetType::Php,
            active: true,
            description: 'A description',
            location: 'frontend',
        ));

        $this->assertSame(10, $result->id);
        $this->assertSame('frontend', $result->location);
    }

    public function test_create_snippet_throws_when_a_successful_response_has_no_array_body(): void
    {
        Functions\when('rest_do_request')->justReturn(new WP_REST_Response(null, 201));

        $this->expectException(SnippetProviderRequestException::class);

        $this->provider->createSnippet(new SnippetData(name: 'New', code: 'echo 1;', type: SnippetType::Php, location: 'frontend'));
    }

    public function test_create_snippet_throws_for_unsupported_type_location_combination(): void
    {
        $this->expectException(UnsupportedLocationException::class);

        $this->provider->createSnippet(new SnippetData(name: 'x', type: SnippetType::Css, location: 'body'));
    }

    public function test_create_snippet_throws_for_text_type(): void
    {
        $this->expectException(UnsupportedLocationException::class);

        $this->provider->createSnippet(new SnippetData(name: 'x', type: SnippetType::Text, location: 'everywhere'));
    }

    // ── updateSnippet ─────────────────────────────────────────────────────────

    public function test_update_snippet_dispatches_a_put_request(): void
    {
        Functions\when('Code_Snippets\get_snippet')->justReturn($this->fakeSnippet(3, false));
        Functions\when('rest_do_request')->alias(function (WP_REST_Request $request): \WP_REST_Response {
            $this->assertSame('/code-snippets/v1/snippets/3', $request->get_route());
            if ($request->get_method() === 'GET') {
                return new WP_REST_Response(['id' => 3, 'name' => 'Before', 'scope' => 'global'], 200);
            }

            $this->assertSame('PUT', $request->get_method());
            $this->assertSame('Updated', $request->get_param('name'));

            return new WP_REST_Response(['active' => true, 'code' => '', 'id' => 3, 'name' => 'Updated', 'scope' => 'global'], 200);
        });

        $result = $this->provider->updateSnippet(3, new SnippetData(name: 'Updated'));
        $this->assertNotNull($result);

        $this->assertSame('Updated', $result->name);
    }

    public function test_update_snippet_returns_null_when_the_snippet_does_not_exist(): void
    {
        Functions\when('Code_Snippets\get_snippet')->justReturn($this->fakeSnippet(999, false));
        Functions\when('rest_do_request')->justReturn(new WP_REST_Response(new \WP_Error('not_found', 'Snippet not found.'), 404));

        $this->assertNull($this->provider->updateSnippet(999, new SnippetData(name: 'x')));
    }

    // Answered as "not found", a failed save would make the CLI create the snippet a second time.
    public function test_update_snippet_throws_when_code_snippets_fails_to_save(): void
    {
        Functions\when('Code_Snippets\get_snippet')->justReturn($this->fakeSnippet(3, false));
        Functions\when('rest_do_request')->alias(static fn(WP_REST_Request $request): WP_REST_Response => $request->get_method() === 'GET'
            ? new WP_REST_Response(['id' => 3, 'name' => 'Before', 'scope' => 'global'], 200)
            : new WP_REST_Response(new \WP_Error('rest_cannot_update', 'The snippet could not be updated.'), 500));

        $this->expectException(SnippetProviderRequestException::class);
        $this->expectExceptionMessage('The snippet could not be updated.');

        $this->provider->updateSnippet(3, new SnippetData(name: 'x'));
    }

    public function test_get_snippet_throws_when_the_read_fails(): void
    {
        Functions\when('Code_Snippets\get_snippet')->justReturn($this->fakeSnippet(3, false));
        Functions\when('rest_do_request')->justReturn(new WP_REST_Response(new \WP_Error('boom', 'Read failed.'), 500));

        $this->expectException(SnippetProviderRequestException::class);

        $this->provider->getSnippet(3);
    }

    public function test_a_refused_activation_carries_the_reason_code_snippets_gives(): void
    {
        $row = ['id' => 3, 'name' => 'x', 'scope' => 'global', 'active' => false];
        Functions\when('rest_do_request')->justReturn(new WP_REST_Response($row + ['code_error' => ['Cannot redeclare function strlen.', 1]], 201));

        $refused = $this->provider->createSnippet(new SnippetData(name: 'x'));

        $this->assertFalse($refused->active);
        $this->assertSame('Cannot redeclare function strlen. (line 1)', $refused->toArray()['activationError']);

        Functions\when('rest_do_request')->justReturn(new WP_REST_Response($row + ['code_error' => ['No line.']], 201));
        $this->assertSame('No line.', $this->provider->createSnippet(new SnippetData(name: 'x'))->activationError);

        Functions\when('rest_do_request')->justReturn(new WP_REST_Response($row + ['code_error' => null], 201));
        $this->assertArrayNotHasKey('activationError', $this->provider->createSnippet(new SnippetData(name: 'x'))->toArray());
    }

    // ── deleteSnippet ─────────────────────────────────────────────────────────

    public function test_delete_snippet_dispatches_a_delete_request(): void
    {
        Functions\when('rest_do_request')->alias(function (WP_REST_Request $request): \WP_REST_Response {
            $this->assertSame('DELETE', $request->get_method());
            $this->assertSame('/code-snippets/v1/snippets/4', $request->get_route());

            return new WP_REST_Response(null, 200);
        });

        $this->assertTrue($this->provider->deleteSnippet(4));
    }

    public function test_delete_snippet_returns_false_when_the_request_errors(): void
    {
        Functions\when('rest_do_request')->justReturn(new WP_REST_Response(new \WP_Error('not_found', 'Snippet not found.'), 404));

        $this->assertFalse($this->provider->deleteSnippet(999));
    }
}
