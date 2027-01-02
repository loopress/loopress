<?php

declare(strict_types=1);

namespace Loopress\Acf;

use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\Narrow;
use Loopress\Shared\RestApi\SyncSanitizer;
use Loopress\Shared\Revision;
use Loopress\Shared\StaleRevisionException;

// ACF has exactly one backend (itself, or nothing), unlike snippets where two interchangeable
// plugins must be arbitrated (see SnippetProvider/SnippetService). No provider interface needed
// here, this talks to ACF's own global functions directly, the same shape as WPCodeSnippetProvider.
class AcfService
{
    public function isActive(): bool
    {
        return function_exists('acf_get_internal_post_type_posts');
    }

    /**
     * The version of the ACF (or SCF) plugin loaded on the site, null when none is. Reported even
     * when isActive() is false: ACF 6.0 or older is loaded but lacks the internal post type API
     * this service needs (6.1 or later), and the CLI says so instead of "ACF is not active".
     */
    public function version(): ?string
    {
        if (!defined('ACF_VERSION')) {
            return null;
        }

        $version = constant('ACF_VERSION');

        return is_string($version) ? $version : null;
    }

    // No requireRegisteredType() guard on the read paths (list/get/delete below): ACF's own
    // acf_get_internal_post_type_posts()/acf_get_internal_post_type()/acf_delete_internal_post_type()
    // already degrade gracefully to []/false/false when a type isn't registered (e.g. an options
    // page nobody called acf_add_options_page() for). There's nothing to guard against, and
    // throwing here would turn a harmless "nothing to pull" into a hard failure that aborts an
    // otherwise-successful multi-type sync. Only upsert() needs the guard: acf_import_internal_post_type()
    // is the one function that silently returns its input unchanged instead of a falsy/empty result.

    /** @return array<int, array<string, mixed>> */
    public function list(string $postType): array
    {
        return array_map(
            fn(array $post): array => $this->prepareForExport($post, $postType),
            acf_get_internal_post_type_posts($postType),
        );
    }

    /** @return array<string, mixed>|null */
    public function get(string $postType, string $key): ?array
    {
        $post = acf_get_internal_post_type($key, $postType);

        if ($post === false) {
            return null;
        }

        $exported             = $this->prepareForExport($post, $postType);
        $exported['revision'] = $this->revisionOf($exported);

        return $exported;
    }

    /**
     * @param array<string, mixed> $data
     * @param string|null $expectedRevision When given, the write is refused unless it
     *        still matches the object's current exported revision, i.e. nothing else changed it
     *        since the caller last read it via get(). A genuinely new object (no post found by
     *        `key` yet) has a null current revision, so an $expectedRevision given for one is
     *        itself a mismatch, same framing as OptionsService's "it no longer exists" case.
     *        This is optimistic concurrency control (a check immediately followed by the write,
     *        both within this one request), not a database-level atomic compare-and-swap.
     * @return array<string, mixed>
     */
    public function upsert(string $postType, array $data, ?string $expectedRevision = null): array
    {
        $this->requireRegisteredType($postType);

        $key = $data['key'] ?? null;
        if (!is_string($key) || $key === '') {
            throw new AcfException('Missing or invalid "key" in the ACF object payload.');
        }

        $problem = AcfShape::problem($postType, $data);
        if ($problem !== null) {
            // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).
            throw new InvalidRequestException($problem);
        }

        if ($expectedRevision !== null) {
            $this->assertRevisionMatches($postType, $key, $expectedRevision);
        }

        $existing = acf_get_internal_post_type_post($key, $postType);
        if ($existing instanceof \WP_Post) {
            $data['ID'] = $existing->ID;
        }

        // Field labels, instructions, choices and a Message field's content are rendered
        // (largely un-escaped) in the block editor for every user who opens a post using this
        // group: strip active content from every string in the import payload so a pushed
        // `<script>`/`onerror=` there can't execute in an admin session. `key`/`ID` and
        // other identifiers carry no active content, so they pass through unchanged.
        // wp_slash(): ACF saves the object and each field through functions that wp_unslash()
        // their input, so an unslashed payload loses a level of backslashes on every push
        // (`^\d+$` stored as `^d+$`).
        $imported = acf_import_internal_post_type(wp_slash(SyncSanitizer::deepArray($data)), $postType);

        // get() re-reads the just-imported object so the response reflects ACF's own
        // server-computed fields (e.g. `modified`); the fallback
        // below only fires if that re-read can't find it (unexpected, but not this method's
        // concern to diagnose), and still needs its own revision computed the same way get()
        // would, so a caller can't tell the two paths apart from the shape of the response.
        $result = $this->get($postType, Narrow::string($imported['key'] ?? $key));
        if ($result !== null) {
            return $result;
        }

        $fallback             = $this->prepareForExport($imported, $postType);
        $fallback['revision'] = $this->revisionOf($fallback);

        return $fallback;
    }

    public function delete(string $postType, string $key): bool
    {
        return acf_delete_internal_post_type($key, $postType);
    }

    // The objects as list() would return them once pushed, without saving anything: the same
    // sanitizing as upsert(), then ACF's own save and load paths, then the same export. A project
    // file only holds what its author wrote (a hand- or agent-written field leaves out `wrapper`,
    // `aria-label`...), so the CLI compares this, not the raw file, against the site.
    // An object ACF cannot read comes back as sent: it reads as changed, without stopping the others
    // of the request, and its push says what to fix (upsert()).
    /**
     * @param array<int, array<string, mixed>> $objects
     * @return array<int, array<string, mixed>>
     */
    public function normalize(string $postType, array $objects): array
    {
        $this->requireRegisteredType($postType);
        /** @var \ACF_Internal_Post_Type $instance not false, requireRegisteredType() refused that */
        $instance = acf_get_internal_post_type_instance($postType);

        // The clone field's load filter would give a clone the `sub_fields` it copies, which the
        // site does not store and get() does not export.
        return $this->withoutCloneFilter(fn(): array => array_map(function (array $post) use ($instance, $postType): array {
            $post = SyncSanitizer::deepArray($post);
            if (AcfShape::problem($postType, $post) !== null) {
                return $post;
            }
            // ACF imports a group's fields one by one, apart from the group itself.
            $fields = $post['fields'] ?? [];
            $post   = $this->roundTrip(
                $post,
                fn(array $acfPost): array => $instance->validate_post($acfPost),
                "acf/pre_update_{$instance->hook_name}",
                "acf/load_{$instance->hook_name}",
            );
            if ($postType === 'acf-field-group') {
                $post['fields'] = $this->roundTripFields($fields);
            }

            return acf_prepare_internal_post_type_for_export($post, $postType);
        }, $objects));
    }

    // What ACF's update_post()/acf_update_field() store, read back the way get_post()/
    // acf_get_field() read it: validate, parse types, the save filter (a checkbox's
    // `default_value: ''` becomes `[]` there), then validate again and the load filter. No
    // unslash: upsert() slashes the payload first, so ACF's own unslash gives it back as sent.
    /**
     * @param array<string, mixed> $acfObject
     * @param callable(array<string, mixed>): array<string, mixed> $validate
     * @param non-empty-string $saveFilter
     * @param non-empty-string $loadFilter
     * @return array<string, mixed>
     */
    private function roundTrip(array $acfObject, callable $validate, string $saveFilter, string $loadFilter): array
    {
        /** @var array<string, mixed> $saved */
        $saved = apply_filters($saveFilter, acf_parse_types($validate($acfObject)));
        unset($saved['_valid']);

        /** @var array<string, mixed> */
        return apply_filters($loadFilter, $validate($saved));
    }

    // Sub fields (repeater, group, flexible content layouts) round-trip on their own, like ACF
    // imports them.
    // ponytail: they keep their nesting while ACF stores them flat and rebuilds them on load; a
    // field type whose filters reshape its sub fields may still read as drift, simulate the flat
    // import if one does.
    /**
     * @return array<int, mixed>
     */
    private function roundTripFields(mixed $fields): array
    {
        if (!is_array($fields)) {
            return [];
        }

        return array_map($this->roundTripField(...), array_values($fields));
    }

    private function roundTripField(mixed $field): mixed
    {
        if (!is_array($field)) {
            return $field;
        }
        $field = Narrow::map($field);

        // acf_update_field() drops empty conditional logic rules inline, not through a filter.
        $conditionalLogic = $field['conditional_logic'] ?? null;
        if (is_array($conditionalLogic)) {
            $field['conditional_logic'] = array_values(array_map(
                fn(mixed $rules): mixed => is_array($rules) ? array_values(array_filter($rules, static fn(mixed $value): bool => (bool) $value)) : $rules,
                array_filter($conditionalLogic, static fn(mixed $value): bool => (bool) $value),
            ));
        }

        $subFields = $field['sub_fields'] ?? null;
        $layouts   = $field['layouts'] ?? null;
        $field     = $this->roundTrip($field, 'acf_validate_field', 'acf/update_field', 'acf/load_field');
        if ($subFields !== null) {
            $field['sub_fields'] = $this->roundTripFields($subFields);
            // ACF's repeater load filter tags each sub field with the repeater's key.
            if (($field['type'] ?? null) === 'repeater' && isset($field['key']) && is_string($field['key'])) {
                $key                 = $field['key'];
                $field['sub_fields'] = array_map(
                    static fn(mixed $sub): mixed => is_array($sub) ? ['parent_repeater' => $key] + $sub : $sub,
                    $field['sub_fields'],
                );
            }
        }

        if (is_array($layouts)) {
            return $this->roundTripLayouts($field, $layouts);
        }

        return $field;
    }

    /**
     * Each flexible content layout's sub_fields go through the same round trip as a field's.
     *
     * @param array<string, mixed> $field the field after its own round trip
     * @param array<mixed> $layouts the layouts as they were before it
     * @return array<string, mixed>
     */
    private function roundTripLayouts(array $field, array $layouts): array
    {
        $roundTripped = $field['layouts'] ?? null;
        $roundTripped = is_array($roundTripped) ? $roundTripped : [];
        foreach ($layouts as $name => $layout) {
            if (is_array($layout) && isset($layout['sub_fields'])) {
                $entry               = $roundTripped[$name] ?? null;
                $entry               = is_array($entry) ? $entry : [];
                $entry['sub_fields'] = $this->roundTripFields($layout['sub_fields']);
                $roundTripped[$name] = $entry;
                $field['layouts']    = $roundTripped;
            }
        }

        return $field;
    }

    /**
     * @param array<string, mixed> $post
     * @return array<string, mixed>
     */
    private function prepareForExport(array $post, string $postType): array
    {
        if ($postType === 'acf-field-group') {
            $post['fields'] = $this->withoutCloneFilter(static fn(): mixed => acf_get_fields($post));
        }

        return acf_prepare_internal_post_type_for_export($post, $postType);
    }

    // The fields as stored, like ACF's own exports read them (they disable its filters first):
    // with the clone filter on, a `seamless` clone is replaced by copies of the fields it clones
    // (a push of that pull deletes the clone) and a `group` clone gains their `sub_fields`. Only
    // this filter: turning off `local` too would hide the fields of a group registered in PHP or
    // local JSON.
    /**
     * @template T
     * @param callable(): T $read
     * @return T
     */
    private function withoutCloneFilter(callable $read): mixed
    {
        $enabled = (bool) acf_is_filter_enabled('clone');
        acf_disable_filter('clone');

        try {
            return $read();
        } finally {
            if ($enabled) {
                acf_enable_filter('clone');
            }
        }
    }

    // A content hash of the exported object, excluding fields ACF itself computes/stamps rather
    // than ones a write actually changes: `modified` is a unix timestamp ACF bumps on every
    // save, already excluded the same way by the CLI's resource-state.ts (ACF_VOLATILE_KEYS)
    // when it diffs local files against remote state, so a push that only round-trips the
    // fields that matter still gets a stable revision to condition its own next write on.
    // wp_json_encode() over a raw json_encode() call: WordPress.WP.AlternativeFunctions flags
    // the latter, and wp_json_encode() is WordPress core's own wrapper (see OptionsService's
    // revisionOf() for the same choice). sha256, not md5: this is a plain change-detection tag,
    // never a security control, but sha256 is exactly as cheap here and isn't flagged as a weak
    // hashing algorithm by a security scanner.
    /** @param array<string, mixed> $exported */
    private function revisionOf(array $exported): string
    {
        unset($exported['modified']);

        return Revision::of($exported);
    }

    // Mirrors OptionsService::assertRevisionMatches(): re-reads the object's current state
    // (rather than trusting anything computed earlier in this request) and refuses the write
    // unless it still matches. A `key` with no post behind it yet has a null current revision,
    // so an $expectedRevision given for one always mismatches; the normal `lps acf push` path
    // for a first-time create simply never sends one (see cli/src/commands/acf/push.ts).
    private function assertRevisionMatches(string $postType, string $key, string $expectedRevision): void
    {
        $current         = $this->get($postType, $key);
        $currentRevision = $current['revision'] ?? null;

        if (!Revision::matches($currentRevision, $expectedRevision)) {
            $found = $currentRevision === null ? 'it no longer exists' : 'its revision is now "' . Narrow::string($currentRevision) . '"';
            // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).
            throw new StaleRevisionException(
                "\"{$key}\" changed on WordPress since it was last read (expected revision \"{$expectedRevision}\", but {$found}). " .
                    'Re-read the object and try again.',
            );
            // phpcs:enable WordPress.Security.EscapeOutput.ExceptionNotEscaped
        }
    }

    // Guards a silent no-op specific to upsert(): acf_import_internal_post_type() against an
    // unregistered type (e.g. an options page nobody called acf_add_options_page() for) returns
    // the input unchanged rather than failing, nothing is persisted but nothing signals that
    // either. The other acf_*_internal_post_type() functions don't need this guard, they
    // already degrade to a falsy/empty result on their own (see the comment above list()).
    //
    // Options pages are not PRO-gated: confirmed working with Secure Custom Fields (the free
    // fork recommended by WordPress.org) during the 2026-07-31 QA pass. Not verified against
    // classic ACF Free.
    private function requireRegisteredType(string $postType): void
    {
        if (acf_get_internal_post_type_instance($postType) === false) {
            throw new AcfException(esc_html(
                "The \"{$postType}\" ACF object type is not registered on this site. If this is an options page, make sure it was added with acf_add_options_page()."
            ));
        }
    }
}
