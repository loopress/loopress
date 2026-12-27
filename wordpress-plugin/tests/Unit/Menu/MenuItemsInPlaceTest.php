<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Menu;

use Brain\Monkey\Functions;
use Loopress\Menu\MenuException;
use Loopress\Menu\MenuService;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use Loopress\Tests\Unit\FakesWordPressText;
use WP_Post;
use WP_Term;

// A push to a menu that has items, on a site kept in memory: what stays, what is written, and what
// is left after a failure.
class MenuItemsInPlaceTest extends BrainMonkeyTestCase
{
    use FakesWordPressText;

    /** @var array<int, WP_Post> */
    private array $posts = [];

    /** @var array<int, array<array-key, list<string>>> */
    private array $meta = [];

    /** @var list<int> the item id of each write, 0 for a created one */
    private array $writes = [];

    // The write that fails, counted from 1.
    private int $failingWrite = 0;

    protected function setUp(): void
    {
        parent::setUp();
        $this->fakeWordPressText();

        $menu           = new WP_Term(new \stdClass());
        $menu->term_id  = 10;
        $menu->slug     = 'main';
        $menu->name     = 'Main';
        $menu->taxonomy = 'nav_menu';
        Functions\when('get_term_by')->justReturn($menu);
        Functions\when('is_wp_error')->alias(static fn(mixed $thing): bool => $thing instanceof \WP_Error);
        Functions\when('wp_json_encode')->alias(static fn(mixed $value): string|false => json_encode($value));
        Functions\when('wp_parse_url')->alias('parse_url');
        Functions\when('sanitize_url')->returnArg();
        Functions\when('maybe_unserialize')->returnArg();
        // New objects on each read, like WordPress.
        $items = fn(): array => array_values(array_map(static fn(WP_Post $post): WP_Post => clone $post, $this->posts));
        Functions\when('get_posts')->alias($items);
        Functions\when('wp_get_nav_menu_items')->alias($items);
        Functions\when('get_post_meta')->alias(function (int $id, string $key = ''): mixed {
            return $key === '' ? $this->meta[$id] ?? [] : $this->meta[$id][$key][0] ?? '';
        });
        Functions\when('delete_metadata')->alias(function (string $type, int $id, string $key): bool {
            unset($this->meta[$id][$key]);

            return true;
        });
        Functions\when('add_post_meta')->alias(function (int $id, string $key, string $value): int {
            $this->meta[$id][$key] = [...$this->meta[$id][$key] ?? [], self::unslashed($value)];

            return 1;
        });
        Functions\when('wp_delete_post')->alias(function (int $id): bool {
            unset($this->posts[$id], $this->meta[$id]);

            return true;
        });
        Functions\when('wp_update_post')->alias($this->updatePost(...));
        Functions\when('wp_update_nav_menu_item')->alias($this->write(...));

        $this->siteHas(1, 'Home', '/', 1);
        $this->siteHas(2, 'Offers', '/shop', 2);
        $this->siteHas(3, 'Sale', '/shop', 3);
        $this->siteHas(4, 'Shoes', '/shoes', 1, 3);
    }

    public function test_only_the_changed_item_is_written_and_every_id_stays(): void
    {
        $this->push([self::item('Home', '/'), self::item('Offers', '/shop'), self::item('Summer sale', '/shop', [self::item('Shoes', '/shoes')])]);

        $this->assertSame([3], $this->writes);
        $this->assertSame([1 => 'Home', 2 => 'Offers', 3 => 'Summer sale', 4 => 'Shoes'], $this->titles());
        $this->assertSame(['icon-3'], $this->meta[3]['icon']);
    }

    public function test_a_moved_item_keeps_its_id_and_its_data(): void
    {
        $this->push([self::item('Sale', '/shop'), self::item('Offers', '/shop', [self::item('Shoes', '/shoes')]), self::item('Home', '/')]);

        $this->assertSame([1 => 'Home', 2 => 'Offers', 3 => 'Sale', 4 => 'Shoes'], $this->titles());
        $this->assertSame([3, 1, 2], [$this->posts[1]->menu_order, $this->posts[3]->menu_order, $this->posts[2]->menu_order]);
        $this->assertSame(['2'], $this->meta[4]['_menu_item_menu_item_parent']);
        $this->assertSame([['icon-1'], ['icon-2'], ['icon-3'], ['icon-4']], array_column($this->meta, 'icon'));
    }

    public function test_an_item_no_longer_in_the_file_is_deleted_and_a_new_one_created(): void
    {
        $this->push([self::item('Home', '/'), self::item('Sale', '/shop', [self::item('Boots', '/boots')])]);

        $this->assertSame([1 => 'Home', 3 => 'Sale', 101 => 'Boots'], $this->titles());
        $this->assertSame(['3'], $this->meta[101]['_menu_item_menu_item_parent']);
        $this->assertArrayNotHasKey('icon', $this->meta[101]);
    }

    // The file has no such field: a push must not empty it.
    public function test_the_title_attribute_of_an_updated_item_stays(): void
    {
        $this->posts[1]->post_excerpt = 'C:\\ tooltip';

        $this->push([self::item('Start', '/'), self::item('Offers', '/shop'), self::item('Sale', '/shop', [self::item('Shoes', '/shoes')])]);

        $this->assertSame('Start', $this->posts[1]->post_title);
        $this->assertSame('C:\\ tooltip', $this->posts[1]->post_excerpt);
    }

    public function test_a_failure_halfway_leaves_the_menu_as_it_was(): void
    {
        $before = serialize([$this->posts, $this->meta]);
        // "Start" is updated, "New" created, then "Sale" fails.
        $this->failingWrite = 3;

        try {
            $this->push([self::item('Start', '/'), self::item('New', '/new'), self::item('Sale!', '/shop'), self::item('Offers', '/shop')]);
            $this->fail('Expected a MenuException.');
        } catch (MenuException $error) {
            $this->assertSame('Failed to update menu item: boom', $error->getMessage());
        }

        $this->assertSame([1, 0, 3], $this->writes);
        foreach ($this->meta as &$meta) {
            ksort($meta);
        }
        unset($meta);
        $this->assertEquals(unserialize($before), [$this->posts, $this->meta]);
    }

    public function test_a_meta_key_made_of_digits_survives_an_update(): void
    {
        $this->meta[3]['123'] = ['kept'];
        // A menu plugin drops its data on the write.
        Functions\when('wp_update_nav_menu_item')->alias(function (int $menuId, int $itemId, array $args): int|\WP_Error {
            /** @var array<string, mixed> $args */
            unset($this->meta[$itemId]['123']);

            return $this->write($menuId, $itemId, $args);
        });

        $this->push([self::item('Home', '/'), self::item('Offers', '/shop'), self::item('Summer sale', '/shop', [self::item('Shoes', '/shoes')])]);

        $this->assertSame(['kept'], $this->meta[3]['123']);
    }

    public function test_data_that_cannot_be_put_back_fails_the_push(): void
    {
        Functions\when('wp_update_nav_menu_item')->alias(function (int $menuId, int $itemId, array $args): int|\WP_Error {
            /** @var array<string, mixed> $args */
            unset($this->meta[$itemId]['icon']);

            return $this->write($menuId, $itemId, $args);
        });
        Functions\when('add_post_meta')->justReturn(false);

        $this->expectException(MenuException::class);
        $this->expectExceptionMessage('Failed to restore the data of menu item 3: icon');

        $this->push([self::item('Home', '/'), self::item('Offers', '/shop'), self::item('Summer sale', '/shop', [self::item('Shoes', '/shoes')])]);
    }

    public function test_an_item_that_cannot_be_put_back_does_not_stop_the_cleanup(): void
    {
        // "Start" is updated, "New" created, then "Sale" fails, and so does every restore.
        $this->failingWrite = 3;
        Functions\when('wp_update_post')->alias(static fn(): never => throw new \LogicException('hook'));

        try {
            $this->push([self::item('Start', '/'), self::item('New', '/new'), self::item('Sale!', '/shop'), self::item('Offers', '/shop')]);
            $this->fail('Expected a MenuException.');
        } catch (MenuException $error) {
            $this->assertSame('Failed to update menu item: boom', $error->getMessage());
        }

        $this->assertNotContains('New', $this->titles());
    }

    /** @param list<array<string, mixed>> $items */
    private function push(array $items): void
    {
        (new MenuService())->upsertMenu('main', 'Main', $items);
    }

    /**
     * @param list<array<string, mixed>> $children
     * @return array<string, mixed>
     */
    private static function item(string $title, string $url, array $children = []): array
    {
        return ['children' => $children, 'title' => $title, 'type' => 'custom', 'url' => $url];
    }

    /** @return array<int, string> */
    private function titles(): array
    {
        ksort($this->posts);

        return array_map(static fn(WP_Post $post): string => $post->post_title, $this->posts);
    }

    private static function unslashed(mixed $value): string
    {
        $text = self::unslash($value);

        return is_string($text) ? $text : '';
    }

    private function siteHas(int $id, string $title, string $url, int $order, int $parentId = 0): void
    {
        $this->posts[$id] = new WP_Post((object) [
            'ID'           => $id,
            'menu_order'   => $order,
            'post_content' => '',
            'post_excerpt' => '',
            'post_parent'  => 0,
            'post_title'   => $title,
            'post_type'    => 'nav_menu_item',
        ]);
        $this->meta[$id] = [
            '_menu_item_menu_item_parent' => [(string) $parentId],
            '_menu_item_type'             => ['custom'],
            '_menu_item_url'              => [$url],
            'icon'                        => ["icon-{$id}"],
        ];
    }

    /** @param array{ID: int, menu_order: int, post_content: string, post_excerpt: string, post_parent: int<0, max>, post_title: string} $post */
    private function updatePost(array $post): int
    {
        $item               = $this->posts[$post['ID']];
        $item->menu_order   = $post['menu_order'];
        $item->post_content = self::unslashed($post['post_content']);
        $item->post_excerpt = self::unslashed($post['post_excerpt']);
        $item->post_parent  = $post['post_parent'];
        $item->post_title   = self::unslashed($post['post_title']);

        return $item->ID;
    }

    // wp_update_nav_menu_item(), with a menu plugin hooked on it that drops its data when the
    // request holds no field of its own. A failing write has already changed the item.
    /** @param array<string, mixed> $args */
    private function write(int $menuId, int $itemId, array $args): \WP_Error|int
    {
        $this->writes[] = $itemId;
        $id             = $itemId === 0 ? 100 + count($this->posts) - 3 : $itemId;
        if ($itemId === 0) {
            $this->siteHas($id, '', '', 0);
        }

        $text                                         = static fn(string $key): string => self::unslashed($args[$key] ?? '');
        $this->posts[$id]->post_title                 = $text('menu-item-title');
        $this->posts[$id]->post_excerpt               = $text('menu-item-attr-title');
        $this->posts[$id]->menu_order                 = is_int($args['menu-item-position']) ? $args['menu-item-position'] : 0;
        $this->meta[$id]['_menu_item_url']            = [$text('menu-item-url')];
        $this->meta[$id]['_menu_item_menu_item_parent'] = [(string) (is_int($args['menu-item-parent-id']) ? $args['menu-item-parent-id'] : 0)];
        unset($this->meta[$id]['icon']);

        return count($this->writes) === $this->failingWrite ? new \WP_Error('fail', 'boom') : $id;
    }
}
