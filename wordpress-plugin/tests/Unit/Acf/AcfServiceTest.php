<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Acf;

use Brain\Monkey\Filters;
use Brain\Monkey\Functions;
use Loopress\Acf\AcfService;
use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\StaleRevisionException;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;
use WP_Post;

class AcfServiceTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;

    private AcfService $service;

    /** @var array<string, bool> */
    private array $filters = [];

    protected function setUp(): void
    {
        parent::setUp();
        // get()'s revision hash goes through wp_json_encode(), unavailable outside a real
        // WordPress load; a plain json_encode() delegate is exactly what it does for the
        // exported arrays reaching it here (see OptionsServiceTest for the same stub).
        Functions\when('wp_json_encode')->alias(static fn (mixed $value): string|false => json_encode($value));
        // WordPress's own wp_slash(): addslashes() on every string leaf.
        Functions\when('wp_slash')->alias(static fn(mixed $value): mixed => self::mapStrings($value, addslashes(...)));
        // ACF's filter switches, a real store so a test can see when the clone filter is off.
        $this->filters = ['clone' => true];
        Functions\when('acf_is_filter_enabled')->alias(fn(string $name): mixed => $this->filters[$name] ?? null);
        Functions\when('acf_disable_filter')->alias(function (string $name): void {
            $this->filters[$name] = false;
        });
        Functions\when('acf_enable_filter')->alias(function (string $name): void {
            $this->filters[$name] = true;
        });
        $this->service = new AcfService();
    }

    /** @param callable(string): string $map */
    private static function mapStrings(mixed $value, callable $map): mixed
    {
        if (is_array($value)) {
            return array_map(static fn(mixed $leaf): mixed => self::mapStrings($leaf, $map), $value);
        }

        return is_string($value) ? $map($value) : $value;
    }

    // ── isActive ─────────────────────────────────────────────────────────────

    #[RunInSeparateProcess]
    public function test_is_not_active_when_acf_functions_are_missing(): void
    {
        // acf_get_internal_post_type_posts() genuinely doesn't exist in the test
        // environment (ACF isn't loaded), so this exercises the real function_exists()
        // check rather than a stub, same convention as CodeSnippetsSnippetProviderTest's
        // isActive() coverage. Runs in its own process: Brain\Monkey's function stubbing
        // is permanent process-wide once used, so another test stubbing this same
        // function first (order is randomized, e.g. by Infection) would otherwise make
        // function_exists() return true here regardless of declaration order.
        $this->assertFalse($this->service->isActive());
    }

    #[RunInSeparateProcess]
    public function test_has_no_version_when_acf_is_not_loaded(): void
    {
        $this->assertNull($this->service->version());
    }

    #[RunInSeparateProcess]
    public function test_reports_the_loaded_acf_version_even_when_too_old(): void
    {
        // ACF 6.0 defines ACF_VERSION but not acf_get_internal_post_type_posts().
        define('ACF_VERSION', '6.0.7');

        $this->assertFalse($this->service->isActive());
        $this->assertSame('6.0.7', $this->service->version());
    }

    // ── list ──────────────────────────────────────────────────────────────────

    public function test_list_attaches_fields_for_field_groups(): void
    {
        Functions\when('acf_get_internal_post_type_posts')->justReturn([['key' => 'group_1']]);
        Functions\expect('acf_get_fields')->once()->with(['key' => 'group_1'])->andReturn([['key' => 'field_1']]);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $result = $this->service->list('acf-field-group');

        $this->assertSame([['key' => 'group_1', 'fields' => [['key' => 'field_1']]]], $result);
    }

    public function test_list_does_not_attach_fields_for_non_field_group_types(): void
    {
        Functions\when('acf_get_internal_post_type_posts')->justReturn([['key' => 'post_type_1']]);
        Functions\expect('acf_get_fields')->never();
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $this->service->list('acf-post-type');
        $this->addToAssertionCount(1);
    }

    // ACF's own acf_get_internal_post_type_posts() already degrades to [] when a type isn't
    // registered (e.g. options pages on ACF Free), confirmed by reading ACF's source, and by
    // manual verification against a real ACF Free install. This must stay a graceful empty
    // result, not an error, so a multi-type `lps acf pull` doesn't abort entirely just because
    // one type (options pages) isn't available.
    public function test_list_returns_empty_array_when_the_target_type_is_not_registered(): void
    {
        Functions\when('acf_get_internal_post_type_posts')->justReturn([]);

        $this->assertSame([], $this->service->list('acf-ui-options-page'));
    }

    // ── get ───────────────────────────────────────────────────────────────────

    public function test_get_returns_null_when_object_not_found(): void
    {
        Functions\when('acf_get_internal_post_type')->justReturn(false);

        $this->assertNull($this->service->get('acf-taxonomy', 'taxonomy_missing'));
    }

    public function test_get_returns_null_when_the_target_type_is_not_registered(): void
    {
        Functions\when('acf_get_internal_post_type')->justReturn(false);

        $this->assertNull($this->service->get('acf-ui-options-page', 'ui_options_page_1'));
    }

    // ── get: revision (#234) ─────────────────────────────────────────────────

    // With the clone filter on, ACF replaces a seamless clone with copies of the fields it
    // clones: the export must hold the clone as stored, and leave the filter as it found it.
    public function test_get_returns_a_seamless_clone_as_stored(): void
    {
        $clone = ['key' => 'field_clone', 'type' => 'clone', 'display' => 'seamless', 'clone' => ['group_src']];
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'group_1']);
        Functions\when('acf_get_fields')->alias(fn(): array => $this->filters['clone']
            ? [['key' => 'field_clone_field_src', 'type' => 'text', '_clone' => 'field_clone']]
            : [$clone]);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $result = $this->service->get('acf-field-group', 'group_1');

        $this->assertSame([$clone], self::at($result, 'fields'));
        $this->assertTrue($this->filters['clone']);
    }

    // A site without the clone field type (ACF free) has no such filter: it stays off.
    public function test_get_leaves_a_missing_clone_filter_off(): void
    {
        $this->filters = [];
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'group_1']);
        Functions\when('acf_get_fields')->justReturn([]);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $this->service->get('acf-field-group', 'group_1');

        $this->assertSame(['clone' => false], $this->filters);
    }

    public function test_get_attaches_a_revision_field(): void
    {
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'taxonomy_1', 'title' => 'Category']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $result = $this->service->get('acf-taxonomy', 'taxonomy_1');

        $this->assertNotNull($result);

        $this->assertArrayHasKey('revision', $result);
        $this->assertIsString($result['revision']);
    }

    public function test_get_revision_is_stable_for_the_same_exported_content(): void
    {
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'taxonomy_1', 'title' => 'Category']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $first  = $this->service->get('acf-taxonomy', 'taxonomy_1');
        $this->assertNotNull($first);
        $second = $this->service->get('acf-taxonomy', 'taxonomy_1');
        $this->assertNotNull($second);

        $this->assertSame($first['revision'], $second['revision']);
    }

    public function test_get_revision_differs_for_different_exported_content(): void
    {
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'taxonomy_1', 'title' => 'Category']);
        $before = $this->service->get('acf-taxonomy', 'taxonomy_1');
        $this->assertNotNull($before);

        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'taxonomy_1', 'title' => 'Categories']);
        $after = $this->service->get('acf-taxonomy', 'taxonomy_1');
        $this->assertNotNull($after);

        $this->assertNotSame($before['revision'], $after['revision']);
    }

    // Regression coverage (#234): `modified` is a unix timestamp ACF bumps on every save,
    // already excluded from diffing by the CLI's resource-state.ts (ACF_VOLATILE_KEYS). A
    // revision that covered it would change on every save even when nothing else did, needlessly
    // invalidating an expectedRevision a caller only just read.
    public function test_get_revision_ignores_the_modified_timestamp(): void
    {
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'taxonomy_1', 'title' => 'Category', 'modified' => 1]);
        $before = $this->service->get('acf-taxonomy', 'taxonomy_1');
        $this->assertNotNull($before);

        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'taxonomy_1', 'title' => 'Category', 'modified' => 2]);
        $after = $this->service->get('acf-taxonomy', 'taxonomy_1');
        $this->assertNotNull($after);

        $this->assertSame($before['revision'], $after['revision']);
    }

    // ── upsert ────────────────────────────────────────────────────────────────

    public function test_upsert_throws_when_key_is_missing(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);

        $this->expectException(\RuntimeException::class);
        $this->service->upsert('acf-post-type', ['title' => 'No key']);
    }

    // Unlike list/get/delete, upsert() must actively guard this case: acf_import_internal_post_type()
    // silently returns its input unchanged for an unregistered type instead of failing, so
    // without this check a push against an unavailable type (e.g. options pages on ACF Free)
    // would be reported as a success even though nothing was persisted.
    public function test_upsert_throws_when_the_target_type_is_not_registered(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(false);

        $this->expectException(\RuntimeException::class);
        $this->service->upsert('acf-ui-options-page', ['key' => 'ui_options_page_1']);
    }

    // Regression coverage: the message used to claim "ACF PRO may be required for options
    // pages", confirmed wrong during the 5th/6th QA passes (options pages work without PRO on
    // Secure Custom Fields). Pins the corrected wording so it can't silently drift back.
    public function test_upsert_error_message_points_at_acf_add_options_page_not_acf_pro(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(false);

        try {
            $this->service->upsert('acf-ui-options-page', ['key' => 'ui_options_page_1']);
            $this->fail('Expected a RuntimeException.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('acf_add_options_page()', $e->getMessage());
            $this->assertStringNotContainsString('PRO', $e->getMessage());
        }
    }

    // ACF would save it, then stop every page of the site on a PHP error.
    public function test_upsert_refuses_an_object_acf_cannot_read(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\expect('acf_import_internal_post_type')->never();

        $this->expectExceptionObject(new InvalidRequestException('"labels" must be an object.'));
        $this->service->upsert('acf-post-type', ['key' => 'post_type_x', 'labels' => null]);
    }

    public function test_upsert_creates_when_no_existing_post_is_found_by_key(): void
    {
        $capturedData = null;

        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_import_internal_post_type')->alias(
            function (array $data) use (&$capturedData): array {
                $capturedData = $data;
                return ['key' => 'post_type_new'];
            }
        );
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'post_type_new']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $result = $this->service->upsert('acf-post-type', ['key' => 'post_type_new', 'title' => 'New']);

        $this->assertNotNull($capturedData);

        $this->assertArrayNotHasKey('ID', $capturedData);
        $this->assertSame('post_type_new', $result['key']);
    }

    public function test_upsert_updates_when_an_existing_post_is_found_by_key(): void
    {
        $existing = new WP_Post(new \stdClass());
        $existing->ID = 42;
        $capturedData = null;

        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn($existing);
        Functions\when('acf_import_internal_post_type')->alias(
            function (array $data) use (&$capturedData): array {
                $capturedData = $data;
                return ['key' => 'post_type_existing'];
            }
        );
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'post_type_existing']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $result = $this->service->upsert('acf-post-type', ['key' => 'post_type_existing', 'title' => 'Updated']);

        $this->assertNotNull($capturedData);

        $this->assertSame(42, $capturedData['ID']);
        $this->assertSame('post_type_existing', $result['key']);
    }

    public function test_upsert_strips_active_content_from_labels_and_field_strings(): void
    {
        $capturedData = null;

        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_import_internal_post_type')->alias(
            function (array $data) use (&$capturedData): array {
                $capturedData = $data;
                return ['key' => 'group_x'];
            }
        );
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'group_x']);
        Functions\when('acf_get_fields')->justReturn([]);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $this->service->upsert('acf-field-group', [
            'key'    => 'group_x',
            'title'  => 'Group <script>evil()</script>',
            'fields' => [
                ['key' => 'field_1', 'label' => 'Name', 'instructions' => 'Enter <img src=x onerror=alert(1)> your name'],
            ],
        ]);

        $this->assertNotNull($capturedData);

        $this->assertSame('group_x', $capturedData['key']); // identifier untouched
        $this->assertSame('Group ', $capturedData['title']);
        $this->assertSame('Enter <img src=x> your name', self::at($capturedData, 'fields', 0, 'instructions'));
        $this->assertSame('Name', self::at($capturedData, 'fields', 0, 'label'));
    }

    // ── upsert: conditional write (#234) ────────────────────────────────────

    // ACF unslashes the object and each field it saves: the payload goes in slashed, so a
    // backslash survives the push instead of losing a level each time.
    public function test_upsert_slashes_the_payload_so_backslashes_survive_acf_unslash(): void
    {
        $stored = null;

        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_import_internal_post_type')->alias(
            function (array $data) use (&$stored): array {
                $stored = self::mapStrings($data, stripslashes(...)); // what ACF's wp_unslash() stores
                return ['key' => 'group_x'];
            }
        );
        Functions\when('acf_get_internal_post_type')->alias(static function () use (&$stored): array {
            return ['key' => 'group_x', 'title' => self::at($stored, 'title')];
        });
        Functions\when('acf_get_fields')->alias(static function () use (&$stored): mixed {
            return self::at($stored, 'fields');
        });
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $result = $this->service->upsert('acf-field-group', [
            'key'    => 'group_x',
            'title'  => 'a\\b',
            'fields' => [['key' => 'field_1', 'instructions' => 'a\\b', 'pattern' => '^\\d+$']],
        ]);

        $this->assertSame('a\\b', $result['title']);
        $this->assertSame('a\\b', self::at($result, 'fields', 0, 'instructions'));
        $this->assertSame('^\\d+$', self::at($result, 'fields', 0, 'pattern'));
    }

    public function test_upsert_succeeds_when_the_expected_revision_still_matches(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'post_type_1', 'title' => 'Current']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);
        Functions\when('acf_import_internal_post_type')->justReturn(['key' => 'post_type_1']);

        $current = $this->service->get('acf-post-type', 'post_type_1');
        $this->assertNotNull($current);
        $currentRevision = self::stringAt($current, 'revision');

        $result = $this->service->upsert('acf-post-type', ['key' => 'post_type_1', 'title' => 'New'], $currentRevision);

        $this->assertSame('post_type_1', $result['key']);
    }

    // Regression coverage (#234): the whole point of the precondition is that a write is
    // refused, not silently applied, once the object no longer holds the content the caller
    // last read.
    public function test_upsert_throws_stale_acf_revision_exception_when_the_object_changed_underneath(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'post_type_1', 'title' => 'Someone else already changed this']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $this->expectException(StaleRevisionException::class);
        $this->service->upsert('acf-post-type', ['key' => 'post_type_1', 'title' => 'New'], 'a-revision-that-no-longer-matches');
    }

    // Regression coverage: the message reaches a REST JSON body then the CLI's stderr, never
    // HTML, so it must not have been run through esc_html().
    public function test_stale_revision_exception_message_is_not_html_escaped(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'post_type_1', 'title' => 'Someone else already changed this']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        try {
            $this->service->upsert('acf-post-type', ['key' => 'post_type_1', 'title' => 'New'], 'a-revision-that-no-longer-matches');
            $this->fail('Expected a StaleRevisionException.');
        } catch (StaleRevisionException $e) {
            $this->assertStringContainsString('"post_type_1"', $e->getMessage());
            $this->assertStringNotContainsString('&quot;', $e->getMessage());
        }
    }

    public function test_upsert_does_not_call_acf_import_internal_post_type_when_the_revision_is_stale(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'post_type_1', 'title' => 'Someone else already changed this']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);
        Functions\expect('acf_import_internal_post_type')->never();

        try {
            $this->service->upsert('acf-post-type', ['key' => 'post_type_1', 'title' => 'New'], 'a-revision-that-no-longer-matches');
        } catch (StaleRevisionException) {
            $this->addToAssertionCount(1);
        }
    }

    // A `key` with no post behind it yet is exactly as much "not the content the caller
    // expected" as one holding different content: a precondition must still refuse the write
    // rather than treat "doesn't exist yet" as an exemption from the check.
    public function test_upsert_throws_stale_acf_revision_exception_when_the_key_does_not_exist_yet(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_get_internal_post_type')->justReturn(false);

        $this->expectException(StaleRevisionException::class);
        $this->service->upsert('acf-post-type', ['key' => 'post_type_new', 'title' => 'New'], 'a-revision-from-when-it-existed');
    }

    public function test_upsert_skips_the_revision_check_entirely_when_none_is_given(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(true);
        Functions\when('acf_get_internal_post_type_post')->justReturn(false);
        Functions\when('acf_import_internal_post_type')->justReturn(['key' => 'post_type_1']);
        Functions\when('acf_get_internal_post_type')->justReturn(['key' => 'post_type_1']);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);

        $result = $this->service->upsert('acf-post-type', ['key' => 'post_type_1', 'title' => 'New']);

        $this->assertSame('post_type_1', $result['key']);
    }

    // ── normalize ─────────────────────────────────────────────────────────────

    // ACF's internal post type instance: validate_post() fills a group default, `hook_name`
    // names its save and load filters.
    private function stubAcfRoundTrip(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(new class() {
            public string $hook_name = 'field_group';

            /**
             * @param array<string, mixed> $post
             * @return array<string, mixed>
             */
            public function validate_post(array $post): array
            {
                return $post + ['active' => true];
            }
        });
        Functions\when('acf_validate_field')->alias(fn(array $field): array => $field + ['wrapper' => ['width' => '']]);
        Functions\when('acf_parse_types')->returnArg(1);
        Functions\when('acf_prepare_internal_post_type_for_export')->returnArg(1);
    }

    public function test_normalize_fills_defaults_at_every_field_depth_without_saving(): void
    {
        $this->stubAcfRoundTrip();
        Functions\expect('acf_import_internal_post_type')->never();

        $group = [
            'key'    => 'group_x',
            'fields' => [
                ['key' => 'field_rows', 'type' => 'repeater', 'sub_fields' => [['key' => 'field_row']]],
                ['key' => 'field_flex', 'type' => 'flexible_content', 'layouts' => ['layout_a' => ['sub_fields' => [['key' => 'field_a']]]]],
            ],
        ];

        $result = $this->service->normalize('acf-field-group', [$group]);

        $this->assertTrue($result[0]['active']);
        [$rows, $flex] = self::arrayAt($result, 0, 'fields');
        $this->assertSame(['width' => ''], self::at($rows, 'wrapper'));
        $this->assertSame(['width' => ''], self::at($rows, 'sub_fields', 0, 'wrapper'));
        $this->assertSame(['width' => ''], self::at($flex, 'layouts', 'layout_a', 'sub_fields', 0, 'wrapper'));
    }

    // ACF stores `parent_repeater` on a repeater's sub fields and get() returns it, so normalize()
    // must too, or a hand-written repeater never diffs clean.
    public function test_normalize_adds_parent_repeater_to_a_repeaters_sub_fields(): void
    {
        $this->stubAcfRoundTrip();

        $group = [
            'key'    => 'group_x',
            'fields' => [
                ['key' => 'field_rows', 'type' => 'repeater', 'sub_fields' => [['key' => 'field_row', 'type' => 'text']]],
                ['key' => 'field_grp', 'type' => 'group', 'sub_fields' => [['key' => 'field_in', 'type' => 'text']]],
            ],
        ];

        $result = $this->service->normalize('acf-field-group', [$group]);

        [$rows, $grp] = self::arrayAt($result, 0, 'fields');
        $this->assertSame('field_rows', self::at($rows, 'sub_fields', 0, 'parent_repeater'));
        $this->assertNull(self::at($grp, 'sub_fields', 0, 'parent_repeater'));
    }

    // A checkbox's update filter stores `default_value: ''` as `[]` (CI, 2026-10-23): the save
    // filters run, and the load filters after them.
    public function test_normalize_runs_the_save_then_load_filters(): void
    {
        $this->stubAcfRoundTrip();
        Filters\expectApplied('acf/update_field')->once()->andReturnUsing(fn(array $field): array => ['default_value' => []] + $field);
        Filters\expectApplied('acf/load_field')->once()->andReturnUsing(function (array $field): array {
            $this->assertSame([], $field['default_value']);
            $this->assertArrayNotHasKey('_valid', $field);

            return $field + ['loaded' => true];
        });
        Filters\expectApplied('acf/pre_update_field_group')->once()->andReturnFirstArg();
        Filters\expectApplied('acf/load_field_group')->once()->andReturnFirstArg();

        $result = $this->service->normalize('acf-field-group', [['key' => 'group_x', 'fields' => [['key' => 'field_x', 'type' => 'checkbox', 'default_value' => '', '_valid' => 1]]]]);

        $this->assertSame([], self::at($result, 0, 'fields', 0, 'default_value'));
        $this->assertTrue(self::at($result, 0, 'fields', 0, 'loaded'));
    }

    public function test_normalize_drops_empty_conditional_logic_rules_like_acf_update_field(): void
    {
        $this->stubAcfRoundTrip();
        $rule  = ['field' => 'field_y', 'operator' => '==', 'value' => '1'];
        $field = ['key' => 'field_x', 'conditional_logic' => [[], [[], $rule]]];

        $result = $this->service->normalize('acf-field-group', [['key' => 'group_x', 'fields' => [$field]]]);

        $this->assertSame([[$rule]], self::at($result, 0, 'fields', 0, 'conditional_logic'));
    }

    public function test_normalize_gives_back_an_object_acf_cannot_read_and_goes_on_with_the_others(): void
    {
        $this->stubAcfRoundTrip();
        $malformed = ['key' => 'group_bad', 'fields' => ['x']];

        $result = $this->service->normalize('acf-field-group', [$malformed, ['key' => 'group_ok', 'fields' => []]]);

        $this->assertSame($malformed, $result[0]);
        $this->assertSame('group_ok', $result[1]['key']);
        $this->assertTrue($result[1]['active']);
    }

    // What upsert() would store is sanitized, so what normalize() compares must be too.
    public function test_normalize_sanitizes_like_upsert(): void
    {
        $this->stubAcfRoundTrip();

        $result = $this->service->normalize('acf-post-type', [['key' => 'post_type_x', 'title' => 'Books <script>evil()</script>']]);

        $this->assertSame('Books ', $result[0]['title']);
    }

    // ACF stores a backslash as sent once upsert() slashed it: normalize() must not drop it,
    // or diff would compare a damaged value with a damaged value.
    public function test_normalize_keeps_backslashes(): void
    {
        $this->stubAcfRoundTrip();

        $result = $this->service->normalize('acf-field-group', [['key' => 'group_x', 'fields' => [['key' => 'field_x', 'instructions' => 'a\\b']]]]);

        $this->assertSame('a\\b', self::at($result, 0, 'fields', 0, 'instructions'));
    }

    // The clone field's load filter gives a clone `sub_fields` the site does not store.
    public function test_normalize_reads_fields_with_the_clone_filter_off(): void
    {
        $this->stubAcfRoundTrip();
        Filters\expectApplied('acf/load_field')->once()->andReturnUsing(function (array $field): array {
            $this->assertFalse($this->filters['clone']);

            return $field;
        });

        $this->service->normalize('acf-field-group', [['key' => 'group_x', 'fields' => [['key' => 'field_c', 'type' => 'clone']]]]);

        $this->assertTrue($this->filters['clone']);
    }

    public function test_normalize_throws_when_the_target_type_is_not_registered(): void
    {
        Functions\when('acf_get_internal_post_type_instance')->justReturn(false);

        $this->expectException(\RuntimeException::class);
        $this->service->normalize('acf-ui-options-page', [['key' => 'ui_options_page_x']]);
    }

    // ── delete ────────────────────────────────────────────────────────────────

    public function test_delete_delegates_to_acf_delete_internal_post_type(): void
    {
        Functions\expect('acf_delete_internal_post_type')->once()->with('taxonomy_1', 'acf-taxonomy')->andReturn(true);

        $this->assertTrue($this->service->delete('acf-taxonomy', 'taxonomy_1'));
    }

    public function test_delete_returns_false_when_the_target_type_is_not_registered(): void
    {
        Functions\when('acf_delete_internal_post_type')->justReturn(false);

        $this->assertFalse($this->service->delete('acf-ui-options-page', 'ui_options_page_1'));
    }
}
