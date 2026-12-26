<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Shared;

use Brain\Monkey\Functions;
use Loopress\Shared\AmbiguousPostSlugException;
use Loopress\Shared\PostByPath;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use WP_Post;

class PostByPathTest extends BrainMonkeyTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Functions\when('is_post_type_hierarchical')->alias(static fn (string $type): bool => $type === 'page');
    }

    public function test_find_returns_the_post_at_the_full_path_without_a_fallback_query(): void
    {
        $profile = $this->post(7, 'profile');
        Functions\expect('get_page_by_path')->once()->with('account/profile', OBJECT, 'page')->andReturn($profile);
        Functions\expect('get_posts')->never();

        $this->assertSame($profile, PostByPath::find('account/profile', 'page'));
    }

    // The NFT bug: a menu file holding `profile` for the child page `account/profile`.
    public function test_find_falls_back_to_the_only_post_with_that_slug(): void
    {
        $profile = $this->post(7, 'profile');
        Functions\when('get_page_by_path')->justReturn(null);
        Functions\expect('get_posts')->once()->andReturnUsing(function (array $args) use ($profile): array {
            $this->assertSame('profile', $args['name']);
            $this->assertSame('page', $args['post_type']);

            return [$profile];
        });

        $this->assertSame($profile, PostByPath::find('profile', 'page'));
    }

    // An option reference to the root `home` must not land on `other/home`.
    public function test_find_exact_does_not_fall_back_to_a_bare_slug(): void
    {
        Functions\when('get_page_by_path')->justReturn(null);
        Functions\expect('get_posts')->never();

        $this->assertNull(PostByPath::find('home', 'page', exact: true));
    }

    public function test_find_refuses_to_pick_between_several_posts_with_that_slug(): void
    {
        Functions\when('get_page_by_path')->justReturn(null);
        Functions\when('get_posts')->justReturn([$this->post(7, 'profile'), $this->post(8, 'profile')]);
        Functions\when('get_page_uri')->alias(static fn (WP_Post $post): string => $post->ID === 7 ? 'account/profile' : 'team/profile');

        $this->expectException(AmbiguousPostSlugException::class);
        $this->expectExceptionMessage('account/profile, team/profile');

        PostByPath::find('profile', 'page');
    }

    // get_page_by_path() searches attachments too: an image named like a missing page is not it.
    public function test_find_ignores_a_post_of_another_type(): void
    {
        Functions\when('get_page_by_path')->justReturn($this->post(3, 'checkout', 'attachment'));
        Functions\when('get_posts')->justReturn([]);

        $this->assertNull(PostByPath::find('checkout', 'page'));
    }

    public function test_find_returns_null_when_nothing_matches(): void
    {
        Functions\when('get_page_by_path')->justReturn(null);
        Functions\when('get_posts')->justReturn([]);

        $this->assertNull(PostByPath::find('ghost', 'page'));
    }

    // A full path is already exact: falling back on its last segment could land on another page.
    public function test_find_does_not_fall_back_for_a_full_path_that_misses(): void
    {
        Functions\when('get_page_by_path')->justReturn(null);
        Functions\expect('get_posts')->never();

        $this->assertNull(PostByPath::find('account/profile', 'page'));
    }

    public function test_path_of_is_the_full_path_for_a_hierarchical_post(): void
    {
        Functions\when('get_page_uri')->justReturn('account/profile');

        $this->assertSame('account/profile', PostByPath::pathOf($this->post(7, 'profile', 'page')));
    }

    public function test_path_of_is_the_slug_for_a_flat_post(): void
    {
        Functions\expect('get_page_uri')->never();

        $this->assertSame('hello', PostByPath::pathOf($this->post(9, 'hello', 'post')));
    }

    public function test_find_trashed_matches_the_path_the_post_had_before_the_trash(): void
    {
        $this->trashHolds([7 => 'account/profile__trashed', 8 => 'team/profile__trashed-2']);

        $this->assertSame(8, PostByPath::findTrashed('team/profile', 'page')?->ID);
        $this->assertNull(PostByPath::findTrashed('profile', 'page'));
    }

    public function test_find_trashed_refuses_to_pick_between_two_posts_that_had_the_same_path(): void
    {
        $this->trashHolds([7 => 'profile__trashed', 8 => 'profile__trashed-2']);

        $this->assertNull(PostByPath::findTrashed('profile', 'page'));
    }

    public function test_a_trashed_post_with_no_original_slug_has_no_path(): void
    {
        Functions\when('get_post_meta')->justReturn('');
        Functions\when('get_page_uri')->justReturn('profile__trashed');

        $this->assertSame('', PostByPath::trashedPathOf($this->post(7, 'profile__trashed')));
    }

    /** @param array<int, string> $uris post id => path in the trash, every one was `profile` before */
    private function trashHolds(array $uris): void
    {
        Functions\when('get_page_uri')->alias(static fn (WP_Post $post): string => $uris[$post->ID]);
        Functions\when('get_post_meta')->justReturn('profile');
        Functions\when('get_posts')->alias(function (array $args) use ($uris): array {
            $this->assertSame(['page', 'trash', 'profile'], [$args['post_type'], $args['post_status'], $args['meta_value']]);

            return array_map(fn (int $id): WP_Post => $this->post($id, 'profile__trashed'), array_keys($uris));
        });
    }

    private function post(int $id, string $slug, string $postType = 'page'): WP_Post
    {
        return new WP_Post((object) [
            'ID'        => $id,
            'post_name' => $slug,
            'post_type' => $postType,
        ]);
    }
}
