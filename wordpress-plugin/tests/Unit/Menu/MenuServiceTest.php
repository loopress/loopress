<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Menu;

use Brain\Monkey\Functions;
use Loopress\Menu\MenuService;
use Loopress\Shared\StaleRevisionException;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use Loopress\Tests\Unit\FakesWordPressText;
use WP_Post;
use WP_Term;

class MenuServiceTest extends BrainMonkeyTestCase
{
    use DigsIntoArrays;
    use FakesWordPressText;

    private MenuService $service;

    protected function setUp(): void
    {
        parent::setUp();
        $this->service = new MenuService();
        $this->fakeWordPressText();

        Functions\when('is_wp_error')->alias(fn(mixed $thing): bool => $thing instanceof \WP_Error);
        Functions\when('wp_parse_url')->alias('parse_url');
        // getMenu()'s revision hash goes through wp_json_encode(), unavailable outside a real
        // WordPress load; a plain json_encode() delegate is exactly what it does for the
        // already-JSON-safe menu data reaching this point.
        Functions\when('wp_json_encode')->alias(static fn (mixed $value): string|false => json_encode($value));
        // PostByPath: a top-level page's path is its slug, and no post_name fallback matches
        // unless a test says otherwise.
        Functions\when('is_post_type_hierarchical')->alias(static fn (string $type): bool => $type === 'page');
        Functions\when('get_page_uri')->alias(static fn (WP_Post $post): string => $post->post_name);
        Functions\when('get_posts')->justReturn([]);
    }

    // ── export (read) ──────────────────────────────────────────────────────

    public function test_get_menu_returns_null_when_no_menu_matches_the_slug(): void
    {
        $this->siteHasMenus();

        $this->assertNull($this->service->getMenu('missing'));
    }

    public function test_get_menu_builds_a_nested_tree_from_flat_items_by_parent(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));

        $custom = $this->fakeItemPost(1, '', '', 1);
        $child  = $this->fakeItemPost(2, 'About', '', 2);
        Functions\when('wp_get_nav_menu_items')->justReturn([$custom, $child]);

        $this->stubItemMeta([
            1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/custom', '_menu_item_menu_item_parent' => '0'],
            2 => [
                '_menu_item_type'             => 'post_type',
                '_menu_item_object'           => 'page',
                '_menu_item_object_id'        => '42',
                '_menu_item_menu_item_parent' => '1',
            ],
        ]);
        Functions\when('get_post')->justReturn($this->fakePost(42, 'about', 'About', 'page'));

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame('main', $menu['slug']);
        $this->assertSame('Main Menu', $menu['name']);
        $this->assertSame([], $menu['warnings']);
        $this->assertCount(1, self::arrayAt($menu, 'items'));
        $this->assertSame('custom', self::at($menu, 'items', 0, 'type'));
        $this->assertSame('/custom', self::at($menu, 'items', 0, 'url'));
        $this->assertCount(1, self::arrayAt($menu, 'items', 0, 'children'));
        $this->assertSame('page', self::at($menu, 'items', 0, 'children', 0, 'object'));
        $this->assertSame('about', self::at($menu, 'items', 0, 'children', 0, 'objectSlug'));
    }

    // Written as the full path, so a push can resolve the child page (get_page_by_path() alone
    // misses a bare `profile`).
    public function test_get_menu_exports_a_child_page_by_its_full_path(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'account', 'Account'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, 'Profile', '', 1)]);
        $this->stubItemMeta([
            1 => [
                '_menu_item_type'             => 'post_type',
                '_menu_item_object'           => 'page',
                '_menu_item_object_id'        => '7',
                '_menu_item_menu_item_parent' => '0',
            ],
        ]);
        Functions\when('get_post')->justReturn($this->fakePost(7, 'profile', 'Profile', 'page'));
        Functions\when('get_page_uri')->justReturn('account/profile');

        $menu = $this->service->getMenu('account');
        $this->assertNotNull($menu);

        $this->assertSame('account/profile', self::at($menu, 'items', 0, 'objectSlug'));
    }

    public function test_get_menu_skips_a_dangling_post_type_item_and_warns(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([
            1 => [
                '_menu_item_type'             => 'post_type',
                '_menu_item_object'           => 'page',
                '_menu_item_object_id'        => '999',
                '_menu_item_menu_item_parent' => '0',
            ],
        ]);
        Functions\when('get_post')->justReturn(null);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame([], $menu['items']);
        $this->assertCount(1, self::arrayAt($menu, 'warnings'));
        $this->assertStringContainsString('999', self::stringAt($menu, 'warnings', 0));
    }

    public function test_get_menu_skips_an_unsupported_item_type_and_warns(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'post_type_archive', '_menu_item_menu_item_parent' => '0']]);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame([], $menu['items']);
        $this->assertStringContainsString('post_type_archive', self::stringAt($menu, 'warnings', 0));
    }

    // wp_update_nav_menu_item() writes menu-item-description to post_content, not post_excerpt.
    public function test_get_menu_reads_the_description_from_post_content(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', 'A description', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/x', '_menu_item_menu_item_parent' => '0']]);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame('A description', self::at($menu, 'items', 0, 'description'));
    }

    // Core saves an empty description on a post or term item as a single space.
    public function test_get_menu_reads_a_single_space_description_as_empty(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', ' ', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/x', '_menu_item_menu_item_parent' => '0']]);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame('', self::at($menu, 'items', 0, 'description'));
    }

    // wp_update_nav_menu_item() stores _menu_item_classes as one array element per class, not a
    // single joined string; every class must survive the round trip, not just the first.
    public function test_get_menu_preserves_every_menu_item_class(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([
            1 => [
                '_menu_item_type'             => 'custom',
                '_menu_item_url'              => '/x',
                '_menu_item_classes'          => ['class-a', 'class-b'],
                '_menu_item_menu_item_parent' => '0',
            ],
        ]);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame(['class-a', 'class-b'], self::at($menu, 'items', 0, 'classes'));
    }

    // A supported item whose direct parent has an unsupported type must not become unreachable
    // from the exported tree just because its parent was skipped.
    public function test_get_menu_reparents_a_supported_item_under_a_skipped_parent(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $skippedParent = $this->fakeItemPost(1, '', '', 1);
        $child         = $this->fakeItemPost(2, '', '', 1);
        Functions\when('wp_get_nav_menu_items')->justReturn([$skippedParent, $child]);
        $this->stubItemMeta([
            1 => ['_menu_item_type' => 'post_type_archive', '_menu_item_menu_item_parent' => '0'],
            2 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/child', '_menu_item_menu_item_parent' => '1'],
        ]);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertCount(1, self::arrayAt($menu, 'items'), 'the child must surface at the top level, not be lost');
        $this->assertSame('/child', self::at($menu, 'items', 0, 'url'));
    }

    public function test_list_menus_exports_every_menu(): void
    {
        Functions\when('wp_get_nav_menus')->justReturn([$this->fakeTerm(1, 'main', 'Main'), $this->fakeTerm(2, 'footer', 'Footer')]);
        Functions\when('wp_get_nav_menu_items')->justReturn([]);

        $result = $this->service->listMenus();

        $this->assertCount(2, $result);
        $this->assertSame('main', $result[0]['slug']);
        $this->assertSame('footer', $result[1]['slug']);
    }

    // ── revision (#234) ──────────────────────────────────────────────────────

    public function test_get_menu_revision_is_stable_for_the_same_content(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/x', '_menu_item_menu_item_parent' => '0']]);

        $first  = $this->service->getMenu('main');
        $this->assertNotNull($first);
        $second = $this->service->getMenu('main');
        $this->assertNotNull($second);

        $this->assertSame($first['revision'], $second['revision']);
    }

    public function test_get_menu_revision_differs_when_items_differ(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);

        $this->stubItemMeta([1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/a', '_menu_item_menu_item_parent' => '0']]);
        $before = $this->service->getMenu('main');
        $this->assertNotNull($before);

        $this->stubItemMeta([1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/b', '_menu_item_menu_item_parent' => '0']]);
        $after = $this->service->getMenu('main');
        $this->assertNotNull($after);

        $this->assertNotSame($before['revision'], $after['revision']);
    }

    // Regression coverage (#234): upsertMenu() writes name and items together, so a revision
    // covering only items would let a later push, still holding the revision from before a
    // name-only rename elsewhere, silently overwrite that rename once the items also change.
    public function test_get_menu_revision_differs_for_a_name_only_change(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Original Name'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        $before = $this->service->getMenu('main');
        $this->assertNotNull($before);

        $this->siteHasMenus($this->fakeTerm(5, 'main', 'New Name'));
        $after = $this->service->getMenu('main');
        $this->assertNotNull($after);

        $this->assertSame($before['items'], $after['items']);
        $this->assertNotSame($before['name'], $after['name']);
        $this->assertNotSame($before['revision'], $after['revision']);
    }

    // ── upsert (write) ────────────────────────────────────────────────────

    // resolveItems() runs before any menu lookup or write, so none of these need a
    // wp_get_nav_menu_object/wp_insert_term stub at all: reaching them would itself be a bug.
    public function test_upsert_menu_throws_before_any_write_when_a_post_type_item_does_not_resolve(): void
    {
        Functions\when('get_page_by_path')->justReturn(false);
        $updateCalled = false;
        Functions\when('wp_update_nav_menu_item')->alias(function () use (&$updateCalled): int {
            $updateCalled = true;
            return 1;
        });

        try {
            $this->service->upsertMenu('main', 'Main', [['object' => 'page', 'objectSlug' => 'ghost', 'type' => 'post_type']]);
            $this->fail('Expected a RuntimeException');
        } catch (\RuntimeException) {
            $this->assertFalse($updateCalled, 'no item should be written when resolution fails');
        }
    }

    public function test_upsert_menu_throws_before_any_write_when_a_taxonomy_item_does_not_resolve(): void
    {
        Functions\when('get_term_by')->justReturn(false);

        $this->expectException(\RuntimeException::class);
        $this->service->upsertMenu('main', 'Main', [['object' => 'category', 'objectSlug' => 'ghost', 'type' => 'taxonomy']]);
    }

    public function test_upsert_menu_rejects_an_unsupported_item_type(): void
    {
        $this->expectException(\RuntimeException::class);
        $this->service->upsertMenu('main', 'Main', [['type' => 'post_type_archive']]);
    }

    public function test_upsert_menu_creates_a_new_menu_with_an_explicit_slug_when_none_exists(): void
    {
        $capture = $this->installFreshMenuCreation(10);
        Functions\when('wp_get_nav_menu_items')->justReturn([]);

        $this->service->upsertMenu('main', 'Main Menu', []);

        $this->assertSame('main', self::at($capture->insertedArgs, 'slug'));
        $this->assertSame('Main Menu', $capture->insertedName);
    }

    public function test_upsert_menu_renames_an_existing_menu_without_changing_its_slug(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Old Name'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);

        $renamed = null;
        Functions\when('wp_update_term')->alias(function (int $termId, string $taxonomy, array $args) use (&$renamed): array {
            $renamed = $args;
            return ['term_id' => $termId];
        });

        $this->service->upsertMenu('main', 'New Name', []);

        $this->assertSame(['name' => 'New Name'], $renamed);
    }

    public function test_upsert_menu_does_not_rename_when_the_name_is_unchanged(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main Menu'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        $renameCalled = false;
        Functions\when('wp_update_term')->alias(function () use (&$renameCalled): array {
            $renameCalled = true;
            return ['term_id' => 10];
        });

        $this->service->upsertMenu('main', 'Main Menu', []);

        $this->assertFalse($renameCalled);
    }

    public function test_upsert_menu_creates_items_top_down_so_children_reference_the_real_new_parent_id(): void
    {
        $this->installFreshMenuCreation(10);
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\when('get_page_by_path')->justReturn($this->fakePost(42, 'about', 'About', 'page'));

        $calls  = [];
        $nextId = 100;
        Functions\when('wp_update_nav_menu_item')->alias(function (int $menuId, int $itemId, array $args) use (&$calls, &$nextId): int {
            $calls[] = $args;
            return $nextId++;
        });

        $this->service->upsertMenu('main', 'Main', [
            [
                'children'   => [['type' => 'custom', 'url' => '/child']],
                'object'     => 'page',
                'objectSlug' => 'about',
                'type'       => 'post_type',
            ],
        ]);

        $this->assertCount(2, $calls);
        $this->assertSame(0, $calls[0]['menu-item-parent-id']);
        $this->assertSame(42, $calls[0]['menu-item-object-id']);
        $this->assertSame(100, $calls[1]['menu-item-parent-id']);
        $this->assertSame('/child', $calls[1]['menu-item-url']);
    }

    public function test_upsert_menu_deletes_every_existing_item_once_the_replacement_is_written(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1), $this->fakeItemPost(2, '', '', 2)]);
        $this->stubItemMeta([1 => [], 2 => []]);

        $deleted = [];
        Functions\when('wp_delete_post')->alias(function (int $id) use (&$deleted): bool {
            $deleted[] = $id;

            return true;
        });

        $this->service->upsertMenu('main', 'Main', []);

        $this->assertSame([1, 2], $deleted);
    }

    // The new items are created before the old ones are deleted (see replaceItems()'s own
    // docblock): if wp_update_nav_menu_item() ever fails partway, the original items must still
    // be there to fail back to, not already gone.
    public function test_upsert_menu_creates_the_replacement_before_deleting_the_originals(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => []]);

        $calls = [];
        Functions\when('wp_update_nav_menu_item')->alias(function () use (&$calls): int {
            $calls[] = 'create';
            return 100;
        });
        Functions\when('wp_delete_post')->alias(function () use (&$calls): bool {
            $calls[] = 'delete';

            return true;
        });

        $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => '/x']]);

        $this->assertSame(['create', 'delete'], $calls);
    }

    // Regression coverage for a real data-loss risk: wp_update_nav_menu_item() failing on item 2
    // of 2, after item 1 already succeeded, must not leave the menu half-migrated. The original
    // item (id 1) is never deleted, and the one new item already created (id 100) is rolled back.
    public function test_upsert_menu_rolls_back_partially_created_items_and_keeps_the_originals_when_a_later_item_fails(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => []]);

        $calls = [];
        $callCount = 0;
        Functions\when('wp_update_nav_menu_item')->alias(function () use (&$calls, &$callCount): \WP_Error|int {
            $callCount++;
            if ($callCount === 2) {
                return new \WP_Error('fail', 'boom');
            }

            $calls[] = ['create', 100];
            return 100;
        });
        Functions\when('wp_delete_post')->alias(function (int $id) use (&$calls): void {
            $calls[] = ['delete', $id];
        });

        try {
            $this->service->upsertMenu('main', 'Main', [
                ['type' => 'custom', 'url' => '/a'],
                ['type' => 'custom', 'url' => '/b'],
            ]);
            $this->fail('Expected a RuntimeException');
        } catch (\RuntimeException) {
            $this->assertSame([['create', 100], ['delete', 100]], $calls);
        }
    }

    // wp_update_nav_menu_item() returns int 0, not just WP_Error, when it fails to insert the
    // post; treating 0 as a valid id would use it as the parent for the item's children and let
    // replaceItems() go on to delete the originals after a replacement that never really happened.
    public function test_upsert_menu_treats_a_zero_item_id_as_a_creation_failure(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => []]);

        Functions\when('wp_update_nav_menu_item')->justReturn(0);
        $deleted = false;
        Functions\when('wp_delete_post')->alias(function () use (&$deleted): bool {
            $deleted = true;

            return true;
        });

        try {
            $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => '/a']]);
            $this->fail('Expected a RuntimeException');
        } catch (\RuntimeException) {
            $this->assertFalse($deleted, 'the original item must not be deleted after a failed create');
        }
    }

    // wp_delete_post() can return false or null on failure, not just a deleted WP_Post. Ignoring
    // that would let upsertMenu() report success while the original item is still there
    // alongside its freshly created replacement.
    public function test_upsert_menu_fails_when_deleting_an_original_item_fails(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_get_nav_menu_items')->justReturn([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => []]);

        Functions\when('wp_update_nav_menu_item')->justReturn(100);
        Functions\when('wp_delete_post')->justReturn(false);

        $this->expectException(\RuntimeException::class);

        $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => '/a']]);
    }

    // Warned, never blocked: a menu is allowed to link off-site, this is only a nudge to
    // double-check before syncing the same menu elsewhere.
    public function test_upsert_menu_warns_but_does_not_block_a_custom_item_pointing_off_environment(): void
    {
        $this->installFreshMenuCreation(10);
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\when('home_url')->justReturn('https://this-site.example');
        Functions\when('wp_update_nav_menu_item')->justReturn(1);

        $menu = $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => 'https://other-site.example/x']]);

        $this->assertNotEmpty($menu['warnings']);
        $this->assertStringContainsString('other-site.example', self::stringAt($menu, 'warnings', 0));
    }

    public function test_upsert_menu_does_not_warn_for_a_same_site_absolute_custom_url(): void
    {
        $this->installFreshMenuCreation(10);
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\when('home_url')->justReturn('https://this-site.example');
        Functions\when('wp_update_nav_menu_item')->justReturn(1);

        $menu = $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => 'https://this-site.example/x']]);

        $this->assertSame([], $menu['warnings']);
    }

    // ── upsert: conditional write (#234) ────────────────────────────────────

    public function test_upsert_menu_succeeds_when_the_expected_revision_still_matches(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        $current = $this->service->getMenu('main');
        $this->assertNotNull($current);
        $currentRevision = self::stringAt($current, 'revision');

        $menu = $this->service->upsertMenu('main', 'Main', [], $currentRevision);

        $this->assertSame('Main', $menu['name']);
    }

    // Regression coverage (#234): the whole point of the precondition is that a write is
    // refused, not silently applied, once the menu no longer holds the name/items the caller
    // last read.
    public function test_upsert_menu_throws_stale_revision_exception_when_the_menu_changed_underneath(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Renamed Elsewhere'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);

        $this->expectException(StaleRevisionException::class);
        $this->service->upsertMenu('main', 'Main', [], 'a-revision-that-no-longer-matches');
    }

    // Regression coverage: the message reaches a REST JSON body then the CLI's stderr, never
    // HTML, so it must not have been run through esc_html().
    public function test_stale_revision_exception_message_is_not_html_escaped(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Renamed Elsewhere'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);

        try {
            $this->service->upsertMenu('main', 'Main', [], 'a-revision-that-no-longer-matches');
            $this->fail('Expected a StaleRevisionException.');
        } catch (StaleRevisionException $e) {
            $this->assertStringContainsString('"main"', $e->getMessage());
            $this->assertStringNotContainsString('&quot;', $e->getMessage());
        }
    }

    public function test_upsert_menu_does_not_write_anything_when_the_revision_is_stale(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Renamed Elsewhere'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\expect('wp_update_term')->never();
        Functions\expect('wp_update_nav_menu_item')->never();

        try {
            $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => '/x']], 'a-revision-that-no-longer-matches');
        } catch (StaleRevisionException) {
            $this->addToAssertionCount(1);
        }
    }

    // A menu that no longer exists at all is exactly as much "not the state the caller expected"
    // as one holding a different name/items: a precondition must still refuse the write rather
    // than treat "vanished" as an exemption from the check.
    public function test_upsert_menu_throws_stale_revision_exception_when_the_menu_no_longer_exists(): void
    {
        $this->siteHasMenus();

        $this->expectException(StaleRevisionException::class);
        $this->service->upsertMenu('main', 'Main', [], 'a-revision-from-when-it-existed');
    }

    public function test_upsert_menu_skips_the_revision_check_entirely_when_none_is_given(): void
    {
        $this->installFreshMenuCreation(10);
        Functions\when('wp_get_nav_menu_items')->justReturn([]);

        $menu = $this->service->upsertMenu('main', 'Main', []);

        $this->assertSame('Main', $menu['name']);
    }

    public function test_delete_menu_returns_false_when_not_found(): void
    {
        $this->siteHasMenus();

        $this->assertFalse($this->service->deleteMenu('missing'));
    }

    public function test_delete_menu_deletes_by_term_id_and_returns_true(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_delete_nav_menu')->alias(fn(int $id): bool => $id === 10);

        $this->assertTrue($this->service->deleteMenu('main'));
    }

    // WordPress's own menu lookup also matches a menu by its name: a slug that is only another
    // menu's name is no menu, and must never reach that other one.
    public function test_a_slug_that_is_only_another_menus_name_matches_no_menu(): void
    {
        $this->siteHasMenus($this->fakeTerm(7, 'footer-menu', 'Footer'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\expect('wp_delete_nav_menu')->never();

        $this->assertNull($this->service->getMenu('footer'));
        $this->assertFalse($this->service->deleteMenu('footer'));
    }

    public function test_a_slug_made_of_digits_is_not_read_as_a_menu_id(): void
    {
        $this->siteHasMenus($this->fakeTerm(7, 'footer-menu', 'Footer'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\expect('wp_delete_nav_menu')->never();

        $this->assertNull($this->service->getMenu('7'));
        $this->assertFalse($this->service->deleteMenu('7'));
    }

    public function test_upsert_menu_creates_its_own_menu_next_to_one_with_that_name(): void
    {
        $menus = [$this->fakeTerm(7, 'footer-menu', 'Footer')];
        $this->siteHasMenus(...$menus);
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\expect('wp_update_term')->never();
        Functions\when('wp_insert_term')->alias(function (string $name, string $taxonomy, array $args) use ($menus): array {
            $this->siteHasMenus(...$menus, ...[$this->fakeTerm(8, self::stringAt($args, 'slug'), $name)]);
            return ['term_id' => 8, 'term_taxonomy_id' => 8];
        });

        $menu = $this->service->upsertMenu('footer', 'Footer links', []);

        $this->assertSame('footer', $menu['slug']);
    }

    public function test_set_locations_rejects_a_slug_that_is_only_another_menus_name(): void
    {
        $this->siteHasMenus($this->fakeTerm(7, 'footer-menu', 'Footer'));
        Functions\when('get_registered_nav_menus')->justReturn(['primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn([]);
        Functions\expect('set_theme_mod')->never();

        $this->expectException(\RuntimeException::class);
        $this->service->setLocations(['primary' => 'footer']);
    }

    // ── text, as WordPress stores it ────────────────────────────────────────

    public function test_a_menu_name_is_read_as_typed_and_not_renamed_when_unchanged(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'R&amp;D'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        Functions\expect('wp_update_term')->never();

        $menu = $this->service->upsertMenu('main', 'R&D', []);

        $this->assertSame('R&D', $menu['name']);
    }

    public function test_backslashes_survive_the_unslash_of_the_wordpress_writes(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('wp_get_nav_menu_items')->justReturn([]);
        $written = [];
        Functions\when('wp_update_term')->alias(static function (int $id, string $taxonomy, array $args) use (&$written): array {
            $written['name'] = self::unslash($args['name']);
            return ['term_id' => $id, 'term_taxonomy_id' => $id];
        });
        Functions\when('wp_update_nav_menu_item')->alias(static function (int $menuId, int $itemId, array $args) use (&$written): int {
            $written['title']       = self::unslash($args['menu-item-title']);
            $written['description'] = self::unslash($args['menu-item-description']);
            return 20;
        });

        $this->service->upsertMenu('main', 'Main \d', [
            ['description' => 'C:\temp', 'title' => 'A \ B', 'type' => 'custom', 'url' => '/x'],
        ]);

        $this->assertSame(['name' => 'Main \d', 'title' => 'A \ B', 'description' => 'C:\temp'], $written);
    }

    // ── locations ───────────────────────────────────────────────────────────

    public function test_get_locations_includes_every_registered_location_and_resolves_assigned_slugs(): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['footer' => 'Footer', 'primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn(['primary' => 10]);
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));

        $locations = $this->service->getLocations();

        $this->assertSame(['footer' => null, 'primary' => 'main'], $locations);
    }

    public function test_set_locations_rejects_an_unregistered_location(): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn([]);

        $this->expectException(\RuntimeException::class);
        $this->service->setLocations(['sidebar' => 'main']);
    }

    public function test_set_locations_rejects_a_slug_with_no_matching_menu(): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn([]);
        $this->siteHasMenus();

        $this->expectException(\RuntimeException::class);
        $this->service->setLocations(['primary' => 'ghost']);
    }

    public function test_set_locations_unassigns_a_location_mapped_to_null(): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn(['primary' => 10]);
        $this->siteHasMenus();

        $stored = null;
        Functions\when('set_theme_mod')->alias(function (string $name, mixed $value) use (&$stored): void {
            $stored = $value;
        });

        $this->service->setLocations(['primary' => null]);

        $this->assertSame([], $stored);
    }

    public function test_set_locations_resolves_the_slug_to_a_term_id_and_persists_via_theme_mod(): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn([]);
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));

        $stored = null;
        Functions\when('set_theme_mod')->alias(function (string $name, mixed $value) use (&$stored): void {
            $stored = $value;
        });

        $this->service->setLocations(['primary' => 'main']);

        $this->assertSame(['primary' => 10], $stored);
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    // The site's menus, found the way WordPress finds them: get_term_by() on the asked field,
    // wp_get_nav_menu_object() by ID, then slug, then name.
    private function siteHasMenus(WP_Term ...$menus): void
    {
        $find = static function (string $field, int|string $value) use ($menus): WP_Term|false {
            foreach ($menus as $menu) {
                $matches = match ($field) {
                    'id'    => is_numeric($value) && $menu->term_id === (int) $value,
                    'name'  => strcasecmp($menu->name, (string) $value) === 0,
                    default => $menu->slug === $value,
                };
                if ($matches) {
                    return $menu;
                }
            }

            return false;
        };

        Functions\when('get_term_by')->alias(
            static fn(string $field, int|string $value, string $taxonomy): WP_Term|false => $taxonomy === 'nav_menu' ? $find($field, $value) : false,
        );
        Functions\when('wp_get_nav_menu_object')->alias(
            static function (int|string $menu) use ($find): WP_Term|false {
                foreach (['id', 'slug', 'name'] as $field) {
                    $found = $find($field, $menu);
                    if ($found !== false) {
                        return $found;
                    }
                }

                return false;
            },
        );
    }

    private function fakeTerm(int $id, string $slug, string $name): WP_Term
    {
        $term           = new WP_Term(new \stdClass());
        $term->term_id  = $id;
        $term->slug     = $slug;
        $term->name     = $name;
        $term->taxonomy = 'nav_menu';

        return $term;
    }

    private function fakePost(int $id, string $slug, string $title, string $postType = 'post'): WP_Post
    {
        return new WP_Post((object) [
            'ID'          => $id,
            'post_name'   => $slug,
            'post_title'  => $title,
            'post_type'   => $postType,
            'post_status' => 'publish',
        ]);
    }

    private function fakeItemPost(int $id, string $title, string $content, int $menuOrder): WP_Post
    {
        return new WP_Post((object) [
            'ID'           => $id,
            'post_title'   => $title,
            'post_content' => $content,
            'menu_order'   => $menuOrder,
            'post_type'    => 'nav_menu_item',
        ]);
    }

    /** @param array<int, array<string, mixed>> $metaByPostId */
    private function stubItemMeta(array $metaByPostId): void
    {
        Functions\when('get_post_meta')->alias(
            fn(int $postId, string $key = ''): mixed => $metaByPostId[$postId][$key] ?? '',
        );
    }

    // Wires get_term_by() to report "not found" until wp_insert_term() (also stubbed
    // here) runs, then a term with $termId: the two must move together, since upsertMenu() looks
    // the slug up again after creating it. Returns a bucket the caller can inspect afterwards.
    private function installFreshMenuCreation(int $termId): \stdClass
    {
        $capture = new \stdClass();

        Functions\when('get_term_by')->alias(
            function () use ($capture, $termId): WP_Term|false {
                if (!(bool) $capture->created) {
                    return false;
                }
                $name = $capture->insertedName;
                $this->assertIsString($name);

                return $this->fakeTerm($termId, self::stringAt($capture->insertedArgs, 'slug'), $name);
            },
        );

        Functions\when('wp_insert_term')->alias(function (string $name, string $taxonomy, array $args) use ($capture, $termId): array {
            $capture->created      = true;
            $capture->insertedArgs = $args;
            $capture->insertedName = $name;
            return ['term_id' => $termId, 'term_taxonomy_id' => $termId];
        });

        // Set after the stubs above, so the static analysis of their closures doesn't carry
        // over `created = false` as if it could never change.
        $capture->created      = false;
        $capture->insertedArgs = ['slug' => ''];
        $capture->insertedName = '';

        return $capture;
    }
}
