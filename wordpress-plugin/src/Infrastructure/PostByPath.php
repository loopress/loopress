<?php

declare(strict_types=1);

namespace Loopress\Infrastructure;

/**
 * Finds a post by the identity Loopress syncs it under, on THIS environment: never a raw ID
 * from another environment. Shared by menus and option page references, which both
 * hit the same trap: get_page_by_path() wants a child page's full path (`account/profile`), so
 * a bare `profile` misses a page that is right there.
 *
 * The full path is tried first. A bare slug (menu files pulled before paths were
 * written) then falls back to a post_name match, but only when
 * exactly one post has it: post_name is unique per parent, not per site, so `account/profile`
 * and `team/profile` can both exist, and picking one would point at the wrong page.
 * With $exact (option references, always pulled as full paths), there is no fallback: a root `home`
 * must never resolve to `other/home`.
 */
final class PostByPath
{
    /** @throws AmbiguousPostSlugException */
    public static function find(string $path, string $postType, bool $exact = false): ?\WP_Post
    {
        // get_page_by_path() also searches attachments, so a page missing here could resolve to an
        // image with the same slug: only a post of the requested type counts.
        $post = get_page_by_path($path, OBJECT, $postType);
        if ($post instanceof \WP_Post && $post->post_type === $postType) {
            return $post;
        }

        if ($exact || str_contains($path, '/')) {
            return null;
        }

        // get_posts() already defaults to suppress_filters => true; spelling it out is an
        // error under wordpress.org Plugin Check.
        $matches = get_posts([
            'name'        => $path,
            'post_type'   => $postType,
            'post_status' => 'any',
            'numberposts' => -1,
        ]);

        if (count($matches) > 1) {
            $paths = array_map(static fn (\WP_Post $candidate): string => self::pathOf($candidate), $matches);
            // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).
            throw new AmbiguousPostSlugException(
                "Several \"{$postType}\" posts have the slug \"{$path}\": " . implode(', ', $paths) .
                '. Use the full path to pick one.',
            );
            // phpcs:enable WordPress.Security.EscapeOutput.ExceptionNotEscaped
        }

        return $matches[0] ?? null;
    }

    /** The identity find() resolves: the full path for a hierarchical post, the slug otherwise. */
    public static function pathOf(\WP_Post $post): string
    {
        return is_post_type_hierarchical($post->post_type) ? (string) get_page_uri($post) : $post->post_name;
    }
}
