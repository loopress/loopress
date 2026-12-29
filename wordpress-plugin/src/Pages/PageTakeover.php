<?php

declare(strict_types=1);

namespace Loopress\Pages;

use Loopress\Shared\Narrow;
use Loopress\Shared\Revision;
use Loopress\Shared\StaleRevisionException;
use WP_Post;

// phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).

/**
 * Taking over a page Loopress did not create (`lps page push --overwrite`), and giving it back
 * (`lps page rollback`). The page as it was lives in the CLI's rollback snapshot; the site only
 * keeps its revision, so a page is given back only when a push took it over, and only as it was
 * then. The meta key starts with '_' for the same reason as ManagedPage's.
 *
 * @phpstan-type Original array{title: string, status: string, content: string, template: string}
 * @psalm-type Original = array{title: string, status: string, content: string, template: string}
 */
final class PageTakeover
{
    public const string META = '_loopress_page_takeover';

    /** @return Original */
    public static function describe(WP_Post $post): array
    {
        return [
            'title'    => $post->post_title,
            'status'   => $post->post_status,
            'content'  => $post->post_content,
            'template' => (string) get_page_template_slug($post),
        ];
    }

    /**
     * What the takeover stores on the page, read before its write: the page's revision, and the
     * Reading settings, which taking over the front page (`home`) can change.
     *
     * @return array{revision: string, showOnFront: string, pageOnFront: int}
     */
    public static function record(WP_Post $post): array
    {
        return [
            'revision'    => Revision::of(self::describe($post)),
            'showOnFront' => Narrow::string(get_option('show_on_front')),
            'pageOnFront' => Narrow::int(get_option('page_on_front')),
        ];
    }

    /**
     * Gives the page back as $original and stops managing it. Every refusal happens before any write.
     *
     * @param Original $original
     */
    public static function release(int $id, array $original): void
    {
        $record   = Narrow::map(get_post_meta($id, self::META, true));
        $revision = Revision::of($original);
        // Given back by an earlier run of a rollback that stopped further on: nothing left to write,
        // even if WordPress has since published it (a scheduled page) or someone has edited it.
        if ($id > 0 && !ManagedPage::isManaged($id) && Revision::matches($record['released'] ?? null, $revision)) {
            return;
        }

        if ($id < 1 || !Revision::matches($record['revision'] ?? null, $revision)) {
            throw new StaleRevisionException('This page was not taken over by the push being undone, so it was left as it is.');
        }

        if (get_post_status($id) === 'trash') {
            wp_untrash_post($id);
        }

        self::write($id, $original);

        self::restoreFrontPage($id, $record);
        delete_post_meta($id, ManagedPage::MARKER_META);
        // Still managed: the rest is what a retry needs.
        if (ManagedPage::isManaged($id)) {
            throw new PageWriteException('WordPress gave this page its content back but could not remove the Loopress marker from it. Roll back again.');
        }

        foreach ([ManagedPage::HTML_META, ManagedPage::FULL_WIDTH_META, ManagedPage::HIDE_TITLE_META] as $key) {
            delete_post_meta($id, $key);
        }
        update_post_meta($id, self::META, ['released' => $revision]);
    }

    /**
     * Notes on a page taken over what a push last did to the Reading settings: giving it back only
     * undoes a change Loopress made.
     *
     * @param 'set'|'unset' $change
     */
    public static function noteFrontPage(int $id, string $change): void
    {
        $record = Narrow::map(get_post_meta($id, self::META, true));
        if (isset($record['revision'])) {
            update_post_meta($id, self::META, ['frontPage' => $change] + $record);
        }
    }

    /**
     * @param int<1, max> $id
     * @param Original $original
     */
    private static function write(int $id, array $original): void
    {
        // Set by hand: wp_update_post() refuses a template the active theme no longer offers.
        if ($original['template'] === '') {
            delete_post_meta($id, '_wp_page_template');
        } else {
            update_post_meta($id, '_wp_page_template', wp_slash($original['template']));
        }

        // The revision proved this title and content were on the site already: they go back as they
        // were, even for a user WordPress would strip markup from (multisite).
        $filtered = has_filter('content_save_pre', 'wp_filter_post_kses') !== false;
        if ($filtered) {
            kses_remove_filters();
        }

        try {
            $result = wp_update_post(wp_slash([
                'ID'            => $id,
                'post_title'    => $original['title'],
                'post_status'   => $original['status'],
                'post_content'  => $original['content'],
                // Already set above: the one read from the page would be checked again.
                'page_template' => '',
            ]), true);
        } finally {
            if ($filtered) {
                kses_init_filters();
            }
        }

        if (is_wp_error($result)) {
            throw new PageWriteException($result->get_error_message());
        }

        $saved = get_post($id);
        // A scheduled page whose date has passed is published by WordPress.
        if ($saved instanceof WP_Post && $original['status'] === 'future') {
            $original['status'] = $saved->post_status;
        }
        if (!$saved instanceof WP_Post || self::describe($saved) !== $original) {
            throw new PageWriteException('WordPress saved this page differently from what it was (another plugin may change pages when they are saved). Loopress still manages it, its content is in the WordPress revisions.');
        }
    }

    /**
     * Only when a push changed them and they are still what it left: this page as the front page
     * (`set`), or the latest posts (`unset`).
     *
     * @param array<string, mixed> $record
     */
    private static function restoreFrontPage(int $id, array $record): void
    {
        $untouched = match ($record['frontPage'] ?? null) {
            'set'   => get_option('show_on_front') === 'page' && Narrow::int(get_option('page_on_front')) === $id,
            'unset' => get_option('show_on_front') === 'posts',
            default => false,
        };
        if (!$untouched) {
            return;
        }

        update_option('show_on_front', Narrow::string($record['showOnFront'] ?? null));
        update_option('page_on_front', Narrow::int($record['pageOnFront'] ?? null));
    }
}
