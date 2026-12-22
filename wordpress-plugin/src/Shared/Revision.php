<?php

declare(strict_types=1);

namespace Loopress\Shared;

// phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).

// The optimistic-concurrency tag every pushed resource carries: `pull` returns it, `push` sends it
// back as expectedRevision, and a write is refused (StaleRevisionException) when it no longer
// matches. Opaque to callers, only ever compared for equality.
final class Revision
{
    // wp_json_encode(), not serialize(): it gives the same bytes for the same data on every call.
    // sha256 is a change-detection tag here, not a security control.
    public static function of(mixed $value): string
    {
        return hash('sha256', (string) wp_json_encode($value));
    }

    // Whether the stored revision still is the expected one. hash_equals(): a constant-time
    // comparison, so the time a refusal takes tells nothing about how much of the tag matched.
    public static function matches(mixed $current, ?string $expected): bool
    {
        if (is_string($current) && is_string($expected)) {
            return hash_equals($current, $expected);
        }

        return $current === $expected;
    }

    // The request's expectedRevision: null when absent. A malformed one is refused, never treated
    // as absent, which would silently drop the precondition.
    public static function expected(mixed $value, string $message = 'If present, "expectedRevision" must be a string.'): ?string
    {
        if ($value !== null && !is_string($value)) {
            throw new InvalidRequestException($message);
        }

        return $value;
    }
}
