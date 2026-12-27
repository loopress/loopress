<?php

declare(strict_types=1);

namespace Loopress\Snippets\Infrastructure;

use Loopress\Shared\Narrow;
use Loopress\Snippets\Contract\SnippetData;
use Loopress\Snippets\Contract\SnippetProvider;
use Loopress\Snippets\Contract\SnippetType;
use Loopress\Snippets\SnippetProviderRequestException;
use Loopress\Snippets\UnsupportedLocationException;

final class WPCodeSnippetProvider implements SnippetProvider
{
    private const string POST_TYPE         = 'wpcode';
    private const string META_NOTE         = '_wpcode_note';
    private const string META_AUTO_INSERT  = '_wpcode_auto_insert';
    private const string META_PRIORITY     = '_wpcode_priority';
    private const string META_SHORTCODE_ATTRIBUTES = '_wpcode_shortcode_attributes';
    private const string TYPE_TAXONOMY     = 'wpcode_type';
    private const string LOCATION_TAXONOMY = 'wpcode_location';
    private const string TAXONOMY          = 'wpcode_tags';

    /**
     * WPCode's own `wpcode_location` taxonomy term slugs, limited to the free-tier locations
     * supported by this integration (see WPCode_Auto_Insert_Everywhere/Site_Wide upstream).
     * These apply to any snippet type.
     */
    private const array UNIVERSAL_LOCATIONS = [
        'body'   => 'site_wide_body',
        'footer' => 'site_wide_footer',
        'header' => 'site_wide_header',
    ];

    /** WPCode terms that only make sense for PHP snippets. */
    private const array PHP_ONLY_LOCATIONS = [
        'admin'      => 'admin_only',
        'everywhere' => 'everywhere',
        'frontend'   => 'frontend_only',
        'once'       => 'on_demand',
    ];

    /**
     * The WPCode terms Loopress maps to a canonical location. WPCode has many more (before
     * content, after paragraph, WooCommerce hooks...): normalize() reports those as the raw WPCode
     * term, so a pull can refuse that snippet instead of silently moving it to the type's default
     * location on the next push.
     */
    private const array LOCATION_TO_CANONICAL = [
        'admin_only'       => 'admin',
        'everywhere'       => 'everywhere',
        'frontend_only'    => 'frontend',
        'on_demand'        => 'once',
        'site_wide_body'   => 'body',
        'site_wide_footer' => 'footer',
        'site_wide_header' => 'header',
    ];

    public function slug(): string
    {
        return 'insert-headers-and-footers';
    }

    public function isActive(): bool
    {
        return post_type_exists(self::POST_TYPE);
    }

    /** @return array<int, SnippetData> */
    public function getSnippets(): array
    {
        $posts = get_posts([
            'post_type'      => self::POST_TYPE,
            'posts_per_page' => -1,
            'post_status'    => ['publish', 'draft'],
        ]);

        return array_map([$this, 'normalize'], $posts);
    }

    public function getSnippet(int $id): ?SnippetData
    {
        $post = get_post($id);
        if (!$post instanceof \WP_Post || $post->post_type !== self::POST_TYPE) {
            return null;
        }

        return $this->normalize($post);
    }

    public function createSnippet(SnippetData $data): SnippetData
    {
        // Resolved purely for its validation side effect: an invalid location must reject
        // the whole create, not leave a post behind with no location term set at all (which
        // silently reads back as the type's default location on the next getSnippet() call).
        if ($data->location !== null) {
            $this->locationTerm($data->type ?? SnippetType::Php, $data->location);
        }

        // wp_slash(): wp_insert_post() unslashes its input. Without it every backslash in the pushed
        // code (a regex, a namespaced class name) is lost.
        $id = wp_insert_post(wp_slash([
            'post_type'    => self::POST_TYPE,
            'post_title'   => sanitize_text_field($data->name ?? ''),
            'post_content' => $data->code ?? '',
            'post_status'  => $data->active === true ? 'publish' : 'draft',
        ]), true);

        if (is_wp_error($id)) {
            throw new SnippetProviderRequestException('Failed to create snippet: ' . esc_html($id->get_error_message()));
        }

        $this->saveMeta($id, $data);
        $this->rebuildCache();

        return $this->getSnippet($id) ?? new SnippetData();
    }

    public function updateSnippet(int $id, SnippetData $data): ?SnippetData
    {
        $post = get_post($id);
        if (!$post instanceof \WP_Post || $post->post_type !== self::POST_TYPE) {
            return null;
        }

        // Same reasoning as createSnippet(): resolved before any write so an invalid
        // location rejects the whole update instead of partially applying it first.
        if ($data->location !== null) {
            $existingTypeTerm = $this->getSingleTerm($id, self::TYPE_TAXONOMY);
            $type             = $data->type ?? (SnippetType::tryFrom($existingTypeTerm) ?? SnippetType::Php);
            $this->locationTerm($type, $data->location);
        }

        $update = ['ID' => $id];

        if ($data->name !== null) {
            $update['post_title'] = sanitize_text_field($data->name);
        }
        if ($data->code !== null) {
            $update['post_content'] = $data->code;
        }
        if ($data->active !== null) {
            $update['post_status'] = $data->active ? 'publish' : 'draft';
        }

        $result = wp_update_post(wp_slash($update), true);
        if (is_wp_error($result)) {
            throw new SnippetProviderRequestException('Failed to update snippet: ' . esc_html($result->get_error_message()));
        }

        $this->saveMeta($id, $data);
        $this->rebuildCache();

        return $this->getSnippet($id);
    }

    public function deleteSnippet(int $id): bool
    {
        $post = get_post($id);
        if (!$post instanceof \WP_Post || $post->post_type !== self::POST_TYPE) {
            return false;
        }

        $deleted = wp_delete_post($id, true) instanceof \WP_Post;
        $this->rebuildCache();

        return $deleted;
    }

    /**
     * WPCode does not run snippets from the `wpcode` posts but from a cache in its `wpcode_snippets`
     * option, which only its own WPCode_Snippet::save() rebuilds. The writes above go through
     * wp_insert_post()/wp_update_post()/wp_delete_post(), so without this a pushed snippet does not
     * run and a removed or deactivated one keeps running.
     */
    private function rebuildCache(): void
    {
        if (function_exists('wpcode')) {
            wpcode()->cache->cache_all_loaded_snippets();
        }
    }

    private function normalize(\WP_Post $post): SnippetData
    {
        $terms               = wp_get_post_terms($post->ID, self::TAXONOMY, ['fields' => 'names']);
        $typeTerm            = $this->getSingleTerm($post->ID, self::TYPE_TAXONOMY);
        $locationTerm        = $this->getSingleTerm($post->ID, self::LOCATION_TAXONOMY);
        $autoInsert          = get_post_meta($post->ID, self::META_AUTO_INSERT, true);
        $priority            = get_post_meta($post->ID, self::META_PRIORITY, true);
        $shortcodeAttributes = get_post_meta($post->ID, self::META_SHORTCODE_ATTRIBUTES, true);
        $note                = get_post_meta($post->ID, self::META_NOTE, true);
        $type                = SnippetType::tryFrom($typeTerm) ?? SnippetType::Php;

        return new SnippetData(
            id: $post->ID,
            name: $post->post_title,
            code: $post->post_content,
            type: $type,
            active: $post->post_status === 'publish',
            description: is_string($note) ? $note : '',
            // WordPress stores a term name HTML-encoded (`R&amp;D`).
            tags: is_wp_error($terms) ? [] : array_map(static fn(string $tag): string => wp_specialchars_decode($tag), $terms),
            location: $this->canonicalLocation($locationTerm, $type),
            insertMethod: '0' === $autoInsert ? 'shortcode' : 'auto',
            priority: '' === $priority ? 10 : Narrow::int($priority),
            shortcodeAttributes: is_array($shortcodeAttributes) ? array_filter($shortcodeAttributes, 'is_string') : [],
        );
    }

    private function canonicalLocation(string $locationTerm, SnippetType $type): string
    {
        if ($locationTerm === '') {
            return $type->defaultLocation();
        }

        return self::LOCATION_TO_CANONICAL[$locationTerm] ?? $locationTerm;
    }

    /** WPCode stores the code type and location as single terms of their own taxonomies, not as post meta. */
    private function getSingleTerm(int $id, string $taxonomy): string
    {
        $terms = wp_get_post_terms($id, $taxonomy, ['fields' => 'slugs']);

        return is_wp_error($terms) || $terms === [] ? '' : (string) $terms[0];
    }

    private function saveMeta(int $id, SnippetData $data): void
    {
        if ($data->description !== null) {
            // As WPCode's own editor stores the note: HTML kept through wp_kses_post(), newlines
            // and `%xx` untouched. update_post_meta() unslashes its value, hence wp_slash().
            update_post_meta($id, self::META_NOTE, wp_slash(wp_kses_post($data->description)));
        }

        if ($data->type !== null) {
            wp_set_post_terms($id, [$data->type->value], self::TYPE_TAXONOMY);
        }

        if ($data->tags !== null) {
            $this->setTags($id, $data->tags);
        }

        if ($data->insertMethod !== null) {
            update_post_meta($id, self::META_AUTO_INSERT, 'shortcode' === $data->insertMethod ? 0 : 1);
        }

        if ($data->location !== null) {
            $existingTypeTerm = $this->getSingleTerm($id, self::TYPE_TAXONOMY);
            $type             = $data->type ?? (SnippetType::tryFrom($existingTypeTerm) ?? SnippetType::Php);
            $term             = $this->locationTerm($type, $data->location);
            wp_set_post_terms($id, [$term], self::LOCATION_TAXONOMY);
        }

        if ($data->priority !== null) {
            update_post_meta($id, self::META_PRIORITY, $data->priority);
        }

        if ($data->shortcodeAttributes !== null) {
            update_post_meta($id, self::META_SHORTCODE_ATTRIBUTES, array_map('sanitize_key', $data->shortcodeAttributes));
        }
    }

    /**
     * @param string[] $tags
     *
     * wp_set_post_terms() already creates any term passed by name that doesn't exist
     * yet in the taxonomy, so there's no need to look up/insert terms by hand first.
     */
    private function setTags(int $id, array $tags): void
    {
        wp_set_post_terms($id, wp_slash($tags), self::TAXONOMY);
    }

    private function locationTerm(SnippetType $type, string $location): string
    {
        if (isset(self::UNIVERSAL_LOCATIONS[$location])) {
            return self::UNIVERSAL_LOCATIONS[$location];
        }

        if ($type === SnippetType::Php && isset(self::PHP_ONLY_LOCATIONS[$location])) {
            return self::PHP_ONLY_LOCATIONS[$location];
        }

        $allowed = $type === SnippetType::Php
            ? 'header, body, footer, everywhere, frontend, admin, once'
            : 'header, body, footer';

        throw new UnsupportedLocationException(esc_html("WPCode does not support the \"{$location}\" location for {$type->value} snippets. Use one of: {$allowed}."));
    }
}
