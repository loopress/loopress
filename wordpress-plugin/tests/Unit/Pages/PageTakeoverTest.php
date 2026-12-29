<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Pages;

use Brain\Monkey\Functions;
use Loopress\Pages\PageTakeover;
use Loopress\Pages\PageWriteException;
use Loopress\Shared\Narrow;
use Loopress\Shared\StaleRevisionException;
use Loopress\Tests\Unit\BrainMonkeyTestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use WP_Post;

// One page, taken over then given back, on a small in-memory WordPress.
class PageTakeoverTest extends BrainMonkeyTestCase
{
    private const array ORIGINAL = ['title' => 'Contact', 'status' => 'publish', 'content' => '<script>call()</script>', 'template' => 'wide'];

    /** @var array<string, string> */
    private array $post = [];

    /** @var array<string, mixed> */
    private array $meta = [];

    /** @var array<string, mixed> */
    private array $options = ['show_on_front' => 'posts', 'page_on_front' => 0];

    /** @var list<string> */
    private array $calls = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->post = ['post_title' => 'Contact', 'post_status' => 'publish', 'post_content' => '<script>call()</script>'];
        $this->meta = ['_wp_page_template' => 'wide', '_yoast' => 'kept'];

        Functions\when('wp_slash')->returnArg();
        Functions\when('is_wp_error')->alias(static fn(mixed $value): bool => $value instanceof \WP_Error);
        Functions\when('get_post')->alias($this->post(...));
        Functions\when('get_post_status')->alias(fn(): string => $this->post['post_status']);
        Functions\when('get_post_type')->justReturn('page');
        Functions\when('get_page_template_slug')->alias(fn(): string => Narrow::string($this->meta['_wp_page_template'] ?? null));
        Functions\when('get_post_meta')->alias(fn(int $id, string $key): mixed => $this->meta[$key] ?? '');
        Functions\when('update_post_meta')->alias(function (int $id, string $key, mixed $value): void {
            $this->meta[$key] = $value;
        });
        Functions\when('delete_post_meta')->alias(function (int $id, string $key): void {
            unset($this->meta[$key]);
        });
        Functions\when('get_option')->alias(fn(string $name): mixed => $this->options[$name]);
        Functions\when('update_option')->alias(function (string $name, mixed $value): void {
            $this->options[$name] = $value;
        });
        Functions\when('has_filter')->justReturn(false);
        Functions\when('wp_untrash_post')->alias(function (): void {
            $this->calls[]             = 'untrash';
            $this->post['post_status'] = 'draft';
        });
        Functions\when('wp_update_post')->alias(function (array $postarr): int {
            $this->calls[] = 'update';
            foreach (array_keys($this->post) as $field) {
                $this->post[$field] = Narrow::string($postarr[$field] ?? null);
            }

            return 7;
        });
    }

    private function post(): WP_Post
    {
        return new WP_Post((object) (['ID' => 7, 'post_type' => 'page', 'post_name' => 'contact'] + $this->post));
    }

    // What PagesController writes when it takes the page over.
    private function takeOver(string $status = 'draft'): void
    {
        $this->meta = [PageTakeover::META => PageTakeover::record($this->post()), '_loopress_page' => '1', '_loopress_page_html' => '<p>v2</p>', '_loopress_page_full_width' => '0', '_loopress_page_hide_title' => '0'] + $this->meta;
        $this->post = ['post_title' => 'Contact us', 'post_status' => $status, 'post_content' => ''];
    }

    public function test_gives_the_page_back_as_it_was_and_stops_managing_it(): void
    {
        $post = $this->post;
        $meta = $this->meta;
        $this->takeOver();
        $this->meta['_wp_page_template'] = 'narrow';

        PageTakeover::release(7, self::ORIGINAL);

        $this->assertSame($post, $this->post);
        $this->assertEquals($meta, array_diff_key($this->meta, [PageTakeover::META => true]));
        $this->assertSame(['released'], array_keys(Narrow::map($this->meta[PageTakeover::META])));
    }

    public function test_gives_back_a_page_without_a_template(): void
    {
        unset($this->meta['_wp_page_template']);
        $this->takeOver();
        $this->meta['_wp_page_template'] = 'narrow';

        PageTakeover::release(7, array_replace(self::ORIGINAL, ['template' => '']));

        $this->assertArrayNotHasKey('_wp_page_template', $this->meta);
    }

    public function test_refuses_anything_but_the_page_that_was_taken_over_before_any_write(): void
    {
        $refusals = 0;
        foreach ([false, true] as $takenOver) {
            if ($takenOver) {
                $this->takeOver();
            }
            $before = [$this->post, $this->meta];
            try {
                PageTakeover::release(7, array_replace(self::ORIGINAL, $takenOver ? ['content' => 'other'] : []));
            } catch (StaleRevisionException) {
                ++$refusals;
            }
            $this->assertSame($before, [$this->post, $this->meta]);
        }

        $this->assertSame(2, $refusals);
        $this->assertSame([], $this->calls);
    }

    public function test_takes_a_trashed_page_out_of_the_trash_first(): void
    {
        $this->takeOver('trash');

        PageTakeover::release(7, self::ORIGINAL);

        $this->assertSame(['untrash', 'update'], $this->calls);
        $this->assertSame('publish', $this->post['post_status']);
    }

    // The content was on the site already: a user without unfiltered_html must not lose its markup.
    public function test_the_content_is_not_filtered_and_the_filters_come_back(): void
    {
        $this->takeOver();
        Functions\when('has_filter')->justReturn(10);
        Functions\when('kses_remove_filters')->alias(function (): void {
            $this->calls[] = 'off';
        });
        Functions\when('kses_init_filters')->alias(function (): void {
            $this->calls[] = 'on';
        });

        PageTakeover::release(7, self::ORIGINAL);

        $this->assertSame(['off', 'update', 'on'], $this->calls);
    }

    public function test_a_page_saved_differently_stays_managed_and_fails(): void
    {
        $this->takeOver();
        Functions\when('wp_update_post')->alias(function (): int {
            $this->post['post_content'] = 'rewritten by a plugin';

            return 7;
        });

        try {
            PageTakeover::release(7, self::ORIGINAL);
            $this->fail('Expected a PageWriteException.');
        } catch (PageWriteException $e) {
            $this->assertStringContainsString('saved this page differently', $e->getMessage());
        }
        $this->assertSame('1', $this->meta['_loopress_page']);
    }

    public function test_a_refused_write_keeps_the_page_managed(): void
    {
        $this->takeOver();
        Functions\when('wp_update_post')->justReturn(new \WP_Error('db', 'Could not update post in the database.'));

        try {
            PageTakeover::release(7, self::ORIGINAL);
            $this->fail('Expected a PageWriteException.');
        } catch (PageWriteException $e) {
            $this->assertSame('Could not update post in the database.', $e->getMessage());
        }
        $this->assertSame('1', $this->meta['_loopress_page']);
    }

    public function test_a_scheduled_page_whose_date_passed_comes_back_published(): void
    {
        $this->post['post_status'] = 'future';
        $this->takeOver();
        Functions\when('wp_update_post')->alias(function (): int {
            $this->post = ['post_title' => 'Contact', 'post_status' => 'publish', 'post_content' => self::ORIGINAL['content']];

            return 7;
        });

        PageTakeover::release(7, array_replace(self::ORIGINAL, ['status' => 'future']));

        $this->assertArrayNotHasKey('_loopress_page', $this->meta);
    }

    // A rollback that stopped on a later page asks again: the page may read differently by then.
    public function test_a_page_already_given_back_is_left_as_it_is(): void
    {
        $this->post['post_status'] = 'future';
        $this->takeOver();
        $original = array_replace(self::ORIGINAL, ['status' => 'future']);
        PageTakeover::release(7, $original);
        $this->post['post_status'] = 'publish';
        $before                    = [$this->post, $this->meta];
        $this->calls               = [];

        PageTakeover::release(7, $original);

        $this->assertSame($before, [$this->post, $this->meta]);
        $this->assertSame([], $this->calls);
    }

    public function test_a_marker_that_cannot_be_removed_keeps_what_a_retry_needs(): void
    {
        $this->takeOver();
        Functions\when('delete_post_meta')->alias(function (int $id, string $key): void {
            if ($key !== '_loopress_page') {
                unset($this->meta[$key]);
            }
        });

        try {
            PageTakeover::release(7, self::ORIGINAL);
            $this->fail('Expected a PageWriteException.');
        } catch (PageWriteException $e) {
            $this->assertStringContainsString('Roll back again', $e->getMessage());
        }
        $this->assertSame('<p>v2</p>', $this->meta['_loopress_page_html']);
        $this->assertArrayHasKey('revision', Narrow::map($this->meta[PageTakeover::META]));
    }

    /** @return array<string, array{array{string, int}, 'set'|'unset'|null, array{string, int}, array{string, int}}> before the takeover, what the push did, at the rollback, after it */
    public static function readingSettings(): array
    {
        return [
            'the push made it the front page'            => [['posts', 0], 'set', ['page', 7], ['posts', 0]],
            'in place of another page'                   => [['page', 3], 'set', ['page', 7], ['page', 3]],
            'the push unset it, going back to draft'     => [['page', 7], 'unset', ['posts', 0], ['page', 7]],
            'it stayed the front page'                   => [['page', 7], null, ['page', 7], ['page', 7]],
            'latest posts chosen since it stayed front'  => [['page', 7], null, ['posts', 0], ['posts', 0]],
            'another front page was chosen since'        => [['posts', 0], 'set', ['page', 4], ['page', 4]],
            'another front page chosen after the unset'  => [['page', 7], 'unset', ['page', 4], ['page', 4]],
        ];
    }

    /**
     * @param array{string, int} $before
     * @param 'set'|'unset'|null $change
     * @param array{string, int} $now
     * @param array{string, int} $after
     */
    #[DataProvider('readingSettings')]
    public function test_puts_back_the_front_page_the_takeover_changed(array $before, ?string $change, array $now, array $after): void
    {
        $this->options = array_combine(['show_on_front', 'page_on_front'], $before);
        $this->takeOver();
        if ($change !== null) {
            PageTakeover::noteFrontPage(7, $change);
        }
        $this->options = array_combine(['show_on_front', 'page_on_front'], $now);

        PageTakeover::release(7, self::ORIGINAL);

        $this->assertSame($after, array_values($this->options));
    }
}
