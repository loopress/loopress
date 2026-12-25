<?php

declare(strict_types=1);

namespace Loopress\Shared;

/**
 * A query with each value replaced by `?`. Values are found in one left-to-right pass, so a quote
 * inside a comment or a `name` can't shift where a string starts. A string cut short by a length
 * cap is a value up to the end. So is one holding a backslash then a quote: that quote ends the
 * string or not depending on MySQL's NO_BACKSLASH_ESCAPES, and a wrong guess would write the next
 * value.
 */
final class SqlValues
{
    // Null when the pattern fails: the caller must not use the query as is.
    public static function mask(string $query): ?string
    {
        return preg_replace(
            '~`[^`]*+`(*SKIP)(*FAIL)|/\*.*?(?:\*/|$)|(?:--\s|\#)[^\n]*+|\'(?:[^\'\\\\]|\\\\[^\']|\'\')*+(?:\'|\\\\?$|\\\\\'.*)|"(?:[^"\\\\]|\\\\[^"]|"")*+(?:"|\\\\?$|\\\\".*)|\b0x[0-9a-f]+\b|\b0b[01]+\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b~is',
            '?',
            $query,
        );
    }
}
