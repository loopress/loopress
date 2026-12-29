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
        $record = Narrow::map(get_post_meta($id, self::META, true));
        if ($id < 1 || !Revision::matches($record['revision'] ?? null, Revision::of($original))) {
            throw new StaleRevisionException('This page was not taken over by the push being undone, so it was left as it is.');
        }

        if (get_post_status($id) === 'trash') {
            wp_untrash_post($id);
        }

        self::write($id, $original);

        self::restoreFrontPage($id, $record);
        foreach ([ManagedPage::MARKER_META, ManagedPage::HTML_META, ManagedPage::FULL_WIDTH_META, ManagedPage::HIDE_TITLE_META, self::META] as $key) {
            delete_post_meta($id, $key);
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
     * Only when the settings are still what the takeover left: this page as the front page, or
     * none when it was the front page and went back to draft.
     *
     * @param array<string, mixed> $record
     */
    private static function restoreFrontPage(int $id, array $record): void
    {
        $showOnFront = Narrow::string($record['showOnFront'] ?? null);
        $pageOnFront = Narrow::int($record['pageOnFront'] ?? null);

        $onFront  = get_option('show_on_front');
        $isFront  = $onFront === 'page' && Narrow::int(get_option('page_on_front')) === $id;
        $wasFront = $showOnFront === 'page' && $pageOnFront === $id;
        if ($isFront === $wasFront || ($wasFront && $onFront !== 'posts')) {
            return;
        }

        update_option('show_on_front', $showOnFront);
        update_option('page_on_front', $pageOnFront);
    }
}
