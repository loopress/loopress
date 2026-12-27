<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Menu;

use Brain\Monkey\Functions;
use Loopress\Menu\MenuService;
use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\StaleRevisionException;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\DigsIntoArrays;
use Loopress\Tests\Unit\FakesWordPressText;
use PHPUnit\Framework\Attributes\DataProvider;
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
        Functions\when('post_type_exists')->justReturn(true);
        Functions\when('sanitize_url')->returnArg();
        Functions\when('maybe_unserialize')->returnArg();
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
        $this->menuHolds([$custom, $child]);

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
        $this->menuHolds([$this->fakeItemPost(1, 'Profile', '', 1)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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

    // WordPress hides an item whose page is in the trash. Dropped from the file, its child would move
    // up a level, and the push of that file would flatten the menu on the site.
    public function test_get_menu_keeps_an_item_whose_page_is_in_the_trash_with_its_children(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuWithATrashedParent();

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertCount(1, self::arrayAt($menu, 'items'));
        $this->assertSame('team', self::at($menu, 'items', 0, 'objectSlug'));
        $this->assertSame('/child', self::at($menu, 'items', 0, 'children', 0, 'url'));
        $this->assertSame(
            ['Menu item 1 links to "team" (page), which is in the trash: the site hides the item until it is restored.'],
            $menu['warnings'],
        );
    }

    // The path would then resolve to the live page on push: the item must not change target.
    public function test_get_menu_skips_a_trashed_target_whose_slug_a_live_page_took(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuWithATrashedParent();
        Functions\when('get_page_by_path')->justReturn($this->fakePost(43, 'team', 'Team', 'page'));

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame('/child', self::at($menu, 'items', 0, 'url'));
        $this->assertStringContainsString('was skipped', self::stringAt($menu, 'warnings', 0));
    }

    public function test_upsert_menu_keeps_the_hidden_item_of_a_trashed_page_and_its_child(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuWithATrashedParent();
        $written = [];
        Functions\when('wp_update_nav_menu_item')->alias(function (int $menuId, int $itemId, array $args) use (&$written): int {
            $written[] = [$itemId, $args['menu-item-parent-id']];
            return $itemId;
        });
        $deleted = [];
        Functions\when('wp_delete_post')->alias(function (int $id) use (&$deleted): bool {
            $deleted[] = $id;
            return true;
        });

        $this->service->upsertMenu('main', 'Main Menu', [
            ['children' => [['type' => 'custom', 'url' => '/child']], 'object' => 'page', 'objectSlug' => 'team', 'type' => 'post_type'],
        ]);

        // Item 1 is as the file says, only the position of its child changes.
        $this->assertSame([[2, 1]], $written);
        $this->assertSame([], $deleted);
    }

    public function test_get_menu_skips_an_item_whose_post_type_is_not_registered(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'post_type', '_menu_item_object' => 'guide', '_menu_item_object_id' => '7']]);
        Functions\when('post_type_exists')->justReturn(false);
        Functions\when('get_post')->justReturn($this->fakePost(7, 'profile', 'Profile', 'guide'));

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame([], $menu['items']);
    }

    public function test_get_menu_does_not_loop_on_hidden_items_that_parent_each_other(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1), $this->fakeItemPost(2, '', '', 2), $this->fakeItemPost(3, '', '', 3)]);
        $this->stubItemMeta([
            1 => ['_menu_item_type' => 'taxonomy', '_menu_item_object' => 'gone', '_menu_item_object_id' => '9', '_menu_item_menu_item_parent' => '2'],
            2 => ['_menu_item_type' => 'taxonomy', '_menu_item_object' => 'gone', '_menu_item_object_id' => '9', '_menu_item_menu_item_parent' => '1'],
            3 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/x', '_menu_item_menu_item_parent' => '1'],
        ]);
        Functions\when('get_term')->justReturn(null);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame('/x', self::at($menu, 'items', 0, 'url'));
    }

    public function test_upsert_menu_moves_a_kept_child_under_the_item_that_replaces_its_parent(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        // Two items the new one could be: neither is kept.
        $parent = $this->fakeItemPost(1, 'A', '', 1);
        $other  = $this->fakeItemPost(3, 'B', '', 3);
        $this->menuHolds([$parent, $this->fakeItemPost(2, '', '', 2), $other], [$parent, $other]);
        $this->stubItemMeta([
            1   => ['_menu_item_type' => 'custom', '_menu_item_url' => '/parent'],
            2   => ['_menu_item_type' => 'taxonomy', '_menu_item_object' => 'gone', '_menu_item_object_id' => '9', '_menu_item_menu_item_parent' => '1'],
            3   => ['_menu_item_type' => 'custom', '_menu_item_url' => '/parent'],
            101 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/parent'],
        ]);
        Functions\when('get_term')->justReturn(null);
        Functions\when('wp_update_nav_menu_item')->justReturn(101);
        Functions\when('wp_delete_post')->justReturn(true);
        $updated = [];
        Functions\when('update_post_meta')->alias(function (int $id, string $key, string $value) use (&$updated): bool {
            $updated[] = [$id, $key, $value];
            return true;
        });

        $this->service->upsertMenu('main', 'Main Menu', [['type' => 'custom', 'url' => '/parent']]);

        $this->assertSame([[2, '_menu_item_menu_item_parent', '101']], $updated);
    }

    // Its taxonomy can come back (an inactive plugin), and the file never held it.
    public function test_upsert_menu_leaves_a_hidden_item_it_could_not_export(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $shown = $this->fakeItemPost(2, '', '', 2);
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1), $shown], [$shown]);
        $this->stubItemMeta([
            1 => ['_menu_item_type' => 'taxonomy', '_menu_item_object' => 'product_cat', '_menu_item_object_id' => '9'],
            2 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/x'],
        ]);
        Functions\when('get_term')->justReturn(null);
        $deleted = [];
        Functions\when('wp_delete_post')->alias(function (int $id) use (&$deleted): bool {
            $deleted[] = $id;
            return true;
        });

        $this->service->upsertMenu('main', 'Main Menu', []);

        $this->assertSame([2], $deleted);
    }

    public function test_get_menu_skips_an_unsupported_item_type_and_warns(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', 'A description', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/x', '_menu_item_menu_item_parent' => '0']]);

        $menu = $this->service->getMenu('main');
        $this->assertNotNull($menu);

        $this->assertSame('A description', self::at($menu, 'items', 0, 'description'));
    }

    // Core saves an empty description on a post or term item as a single space.
    public function test_get_menu_reads_a_single_space_description_as_empty(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([$this->fakeItemPost(1, '', ' ', 1)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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
        $this->menuHolds([$skippedParent, $child]);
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
        $this->menuHolds([]);

        $result = $this->service->listMenus();

        $this->assertCount(2, $result);
        $this->assertSame('main', $result[0]['slug']);
        $this->assertSame('footer', $result[1]['slug']);
    }

    // ── revision (#234) ──────────────────────────────────────────────────────

    public function test_get_menu_revision_is_stable_for_the_same_content(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);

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
        $this->menuHolds([]);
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
        $this->expectExceptionMessage(esc_html('Menu item type "post_type_archive" is not supported. Use one of: post_type, taxonomy, custom.'));
        $this->service->upsertMenu('main', 'Main', [['type' => 'post_type_archive']]);
    }

    public function test_upsert_menu_creates_a_new_menu_with_an_explicit_slug_when_none_exists(): void
    {
        $capture = $this->installFreshMenuCreation(10);
        $this->menuHolds([]);

        $this->service->upsertMenu('main', 'Main Menu', []);

        $this->assertSame('main', self::at($capture->insertedArgs, 'slug'));
        $this->assertSame('Main Menu', $capture->insertedName);
    }

    public function test_upsert_menu_renames_an_existing_menu_without_changing_its_slug(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Old Name'));
        $this->menuHolds([]);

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
        $this->menuHolds([]);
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
        $this->menuHolds([]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1), $this->fakeItemPost(2, '', '', 2)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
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
        $this->menuHolds([]);
        Functions\when('home_url')->justReturn('https://this-site.example');
        Functions\when('wp_update_nav_menu_item')->justReturn(1);

        $menu = $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => 'https://other-site.example/x']]);

        $this->assertNotEmpty($menu['warnings']);
        $this->assertStringContainsString('other-site.example', self::stringAt($menu, 'warnings', 0));
    }

    public function test_upsert_menu_does_not_warn_for_a_same_site_absolute_custom_url(): void
    {
        $this->installFreshMenuCreation(10);
        $this->menuHolds([]);
        Functions\when('home_url')->justReturn('https://this-site.example');
        Functions\when('wp_update_nav_menu_item')->justReturn(1);

        $menu = $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => 'https://this-site.example/x']]);

        $this->assertSame([], $menu['warnings']);
    }

    // ── upsert: conditional write (#234) ────────────────────────────────────

    public function test_upsert_menu_succeeds_when_the_expected_revision_still_matches(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        $this->menuHolds([]);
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
        $this->menuHolds([]);

        $this->expectException(StaleRevisionException::class);
        $this->service->upsertMenu('main', 'Main', [], 'a-revision-that-no-longer-matches');
    }

    // Regression coverage: the message reaches a REST JSON body then the CLI's stderr, never
    // HTML, so it must not have been run through esc_html().
    public function test_stale_revision_exception_message_is_not_html_escaped(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Renamed Elsewhere'));
        $this->menuHolds([]);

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
        $this->menuHolds([]);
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
        $this->menuHolds([]);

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
        $this->menuHolds([]);
        Functions\expect('wp_delete_nav_menu')->never();

        $this->assertNull($this->service->getMenu('footer'));
        $this->assertFalse($this->service->deleteMenu('footer'));
    }

    public function test_a_slug_made_of_digits_is_not_read_as_a_menu_id(): void
    {
        $this->siteHasMenus($this->fakeTerm(7, 'footer-menu', 'Footer'));
        $this->menuHolds([]);
        Functions\expect('wp_delete_nav_menu')->never();

        $this->assertNull($this->service->getMenu('7'));
        $this->assertFalse($this->service->deleteMenu('7'));
    }

    public function test_upsert_menu_creates_its_own_menu_next_to_one_with_that_name(): void
    {
        $menus = [$this->fakeTerm(7, 'footer-menu', 'Footer')];
        $this->siteHasMenus(...$menus);
        $this->menuHolds([]);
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
        $this->menuHolds([]);
        Functions\expect('wp_update_term')->never();

        $menu = $this->service->upsertMenu('main', 'R&D', []);

        $this->assertSame('R&D', $menu['name']);
    }

    public function test_backslashes_survive_the_unslash_of_the_wordpress_writes(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        $this->menuHolds([]);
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

    // ── the whole menu, read and written ─────────────────────────────────────

    public function test_get_menu_orders_the_items_by_their_position_whatever_the_order_they_come_in(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([
            $this->fakeItemPost(3, 'Third', '', 3),
            $this->fakeItemPost(1, 'First', '', 1),
            // Its parent is no longer in the menu: it shows at the top.
            $this->fakeItemPost(2, 'Second', '', 2),
        ]);
        $this->stubItemMeta([
            1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/1', '_menu_item_menu_item_parent' => '0'],
            2 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/2', '_menu_item_menu_item_parent' => '99'],
            3 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/3', '_menu_item_menu_item_parent' => '0'],
        ]);

        $this->assertSame(['First', 'Second', 'Third'], array_column(self::arrayAt($this->service->getMenu('main'), 'items'), 'title'));
    }

    public function test_get_menu_keeps_an_item_under_the_nearest_parent_it_can_export(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([
            $this->fakeItemPost(1, 'Shop', '', 1),
            $this->fakeItemPost(2, 'Archive', '', 2),
            $this->fakeItemPost(3, 'Sale', '', 3),
        ]);
        $this->stubItemMeta([
            1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/shop', '_menu_item_menu_item_parent' => '0'],
            2 => ['_menu_item_type' => 'post_type_archive', '_menu_item_menu_item_parent' => '1'],
            3 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/sale', '_menu_item_menu_item_parent' => '2'],
        ]);

        $menu = $this->service->getMenu('main');

        $this->assertCount(1, self::arrayAt($menu, 'items'));
        $this->assertSame('Sale', self::at($menu, 'items', 0, 'children', 0, 'title'));
    }

    public function test_get_menu_leaves_out_the_empty_classes_wordpress_stores(): void
    {
        $this->siteHasMenus($this->fakeTerm(5, 'main', 'Main Menu'));
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'custom', '_menu_item_url' => '/x', '_menu_item_classes' => ['', 'cta', '', 'wide']]]);

        $this->assertSame(['cta', 'wide'], self::at($this->service->getMenu('main'), 'items', 0, 'classes'));
    }

    public function test_upsert_menu_writes_every_field_of_every_item(): void
    {
        $this->installFreshMenuCreation(10);
        $this->menuHolds([]);
        Functions\when('get_page_by_path')->justReturn($this->fakePost(42, 'about', 'About', 'page'));
        $calls = [];
        Functions\when('wp_update_nav_menu_item')->alias(static function (int $menuId, int $itemId, array $args) use (&$calls): int {
            $calls[] = [$menuId, $itemId, $args];

            return 100 + count($calls);
        });

        $this->service->upsertMenu('main', 'Main', [
            ['type' => 'custom', 'url' => '/shop', 'title' => 'Shop', 'children' => ['a' => ['type' => 'custom', 'url' => '/sale']]],
            [
                'type' => 'post_type', 'object' => 'page', 'objectSlug' => 'about', 'title' => 'About us', 'description' => 'Who we are',
                'target' => '_blank', 'xfn' => 'me', 'classes' => ['cta', 'wide'],
            ],
        ]);

        $custom = static fn(string $url, string $title, int $position, int $parentId): array => [
            'menu-item-classes'     => '',
            'menu-item-description' => '',
            'menu-item-position'    => $position,
            'menu-item-status'      => 'publish',
            'menu-item-target'      => '',
            'menu-item-title'       => $title,
            'menu-item-type'        => 'custom',
            'menu-item-xfn'         => '',
            'menu-item-object'      => '',
            'menu-item-object-id'   => 0,
            'menu-item-url'         => $url,
            'menu-item-parent-id'   => $parentId,
        ];
        // Item 0 always: WordPress then creates the item instead of changing one of another menu.
        $this->assertSame([
            [10, 0, $custom('/shop', 'Shop', 1, 0)],
            [10, 0, $custom('/sale', '', 1, 101)],
            [10, 0, [
                'menu-item-classes'     => 'cta wide',
                'menu-item-description' => 'Who we are',
                'menu-item-position'    => 2,
                'menu-item-status'      => 'publish',
                'menu-item-target'      => '_blank',
                'menu-item-title'       => 'About us',
                'menu-item-type'        => 'post_type',
                'menu-item-xfn'         => 'me',
                'menu-item-object'      => 'page',
                'menu-item-object-id'   => 42,
                'menu-item-url'         => '',
                'menu-item-parent-id'   => 0,
            ],],
        ], $calls);
    }

    public function test_upsert_menu_reports_the_warnings_of_the_push_then_those_of_the_site(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        Functions\when('home_url')->justReturn('https://this-site.example');
        Functions\when('wp_update_nav_menu_item')->justReturn(20);
        Functions\when('wp_delete_post')->justReturn($this->fakePost(1, 'x', 'x'));
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1)]);
        $this->stubItemMeta([1 => ['_menu_item_type' => 'post_type_archive']]);

        $menu = $this->service->upsertMenu('main', 'Main', [
            ['type' => 'custom', 'url' => 'https://a.example/x'],
            ['type' => 'custom', 'url' => 'https://b.example/x'],
        ]);

        $this->assertSame([
            'Custom menu item URL "https://a.example/x" points to a different domain ("a.example") than this environment ("this-site.example"). Check that this is intentional before syncing it to another environment.',
            'Custom menu item URL "https://b.example/x" points to a different domain ("b.example") than this environment ("this-site.example"). Check that this is intentional before syncing it to another environment.',
            'Menu item 1 has an unsupported type "post_type_archive" and was skipped. Only post_type, taxonomy, and custom items are synced.',
        ], $menu['warnings']);
    }

    /** @return array<string, array{array<string, string>, string}> item, error */
    public static function itemsWithNoTarget(): array
    {
        $noTarget = 'A "post_type" menu item must include a non-empty "object" and "objectSlug".';

        return [
            'no slug'                  => [['type' => 'post_type', 'object' => 'page'], $noTarget],
            'no object'                => [['type' => 'post_type', 'objectSlug' => 'about'], $noTarget],
            'a page this site has not' => [
                ['type' => 'post_type', 'object' => 'page', 'objectSlug' => 'ghost'],
                'No "page" post with slug "ghost" was found on this environment. Menu items are resolved by identity, they cannot reference content that does not exist here.',
            ],
            'a term this site has not' => [
                ['type' => 'taxonomy', 'object' => 'category', 'objectSlug' => 'ghost'],
                'No "category" term with slug "ghost" was found on this environment. Menu items are resolved by identity, they cannot reference content that does not exist here.',
            ],
        ];
    }

    /** @param array<string, string> $item */
    #[DataProvider('itemsWithNoTarget')]
    public function test_upsert_menu_says_why_an_item_points_at_nothing(array $item, string $error): void
    {
        $this->siteHasMenus();
        Functions\when('get_page_by_path')->justReturn(null);

        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage(esc_html($error));
        $this->service->upsertMenu('main', 'Main', [$item]);
    }

    public function test_upsert_menu_gives_wordpress_own_reason_when_an_item_is_refused(): void
    {
        $this->installFreshMenuCreation(10);
        $this->menuHolds([]);
        Functions\when('wp_update_nav_menu_item')->justReturn(new \WP_Error('invalid', 'The given object ID is not valid.'));

        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('Failed to create menu item: The given object ID is not valid.');
        $this->service->upsertMenu('main', 'Main', [['type' => 'custom', 'url' => '/x']]);
    }

    public function test_a_stale_revision_names_what_the_site_holds_now(): void
    {
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Renamed Elsewhere'));
        $this->menuHolds([]);
        $revision = self::stringAt($this->service->getMenu('main'), 'revision');

        $this->assertSame(
            "\"main\" changed on WordPress since it was last read (expected revision \"old\", but its revision is now \"{$revision}\"). Re-read the menu and try again.",
            $this->staleMessage(),
        );

        $this->siteHasMenus();
        $this->assertSame(
            '"main" changed on WordPress since it was last read (expected revision "old", but it no longer exists). Re-read the menu and try again.',
            $this->staleMessage(),
        );
    }

    private function staleMessage(): string
    {
        try {
            $this->service->upsertMenu('main', 'Main', [], 'old');
        } catch (StaleRevisionException $e) {
            return $e->getMessage();
        }
        $this->fail('Expected a StaleRevisionException.');
    }

    // ── locations ───────────────────────────────────────────────────────────

    public function test_get_locations_never_asks_wordpress_for_the_menu_of_an_empty_location(): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['footer' => 'Footer', 'primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn(['primary' => 0]);
        Functions\expect('wp_get_nav_menu_object')->never();

        $this->assertSame(['footer' => null, 'primary' => null], $this->service->getLocations());
    }

    public function test_set_locations_handles_every_location_after_one_it_empties(): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['footer' => 'Footer', 'primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn(['footer' => 8]);
        $this->siteHasMenus($this->fakeTerm(10, 'main', 'Main'));
        $stored = null;
        Functions\when('set_theme_mod')->alias(static function (string $name, mixed $value) use (&$stored): void {
            $stored = [$name, $value];
        });

        $this->service->setLocations(['footer' => null, 'primary' => 'main']);

        $this->assertSame(['nav_menu_locations', ['primary' => 10]], $stored);
    }

    /** @return array<string, array{mixed}> */
    public static function slugsThatAreNone(): array
    {
        return ['an empty string' => [''], 'a menu ID' => [10]];
    }

    #[DataProvider('slugsThatAreNone')]
    public function test_set_locations_refuses_what_is_not_a_slug(mixed $slug): void
    {
        Functions\when('get_registered_nav_menus')->justReturn(['primary' => 'Primary']);
        Functions\when('get_nav_menu_locations')->justReturn([]);
        $this->siteHasMenus();

        $this->expectException(InvalidRequestException::class);
        $this->expectExceptionMessage(esc_html('Location "primary" must map to a menu slug string or null.'));
        $this->service->setLocations(['primary' => $slug]);
    }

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

    // Item 1 links to the trashed page 42 (`team`), item 2 (`/child`) is under it. WordPress shows item 2 only.
    private function menuWithATrashedParent(): void
    {
        $child   = $this->fakeItemPost(2, '', '', 2);
        $trashed = new WP_Post((object) ['ID' => 42, 'post_name' => 'team__trashed', 'post_type' => 'page', 'post_status' => 'trash']);
        $this->menuHolds([$this->fakeItemPost(1, '', '', 1), $child], [$child], [$trashed]);
        $this->stubItemMeta([
            1  => ['_menu_item_type' => 'post_type', '_menu_item_object' => 'page', '_menu_item_object_id' => '42'],
            2  => ['_menu_item_type' => 'custom', '_menu_item_url' => '/child', '_menu_item_menu_item_parent' => '1'],
            42 => ['_wp_desired_post_slug' => 'team'],
        ]);
        Functions\when('get_post')->justReturn($trashed);
        Functions\when('get_page_by_path')->justReturn(null);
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

    /**
     * The site's menu items (get_posts), and the ones WordPress shows outside wp-admin.
     *
     * @param list<WP_Post> $items
     * @param list<WP_Post>|null $shown every item when null
     * @param list<WP_Post> $trashed what a query for trashed posts finds
     */
    private function menuHolds(array $items, ?array $shown = null, array $trashed = []): void
    {
        Functions\when('wp_get_nav_menu_items')->justReturn($shown ?? $items);
        Functions\when('get_posts')->alias(static fn (array $args): array => match (true) {
            $args['post_type'] === 'nav_menu_item' => $items,
            $args['post_status'] === 'trash'       => $trashed,
            default                                => [],
        });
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
