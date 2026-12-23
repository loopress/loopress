<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit;

use Brain\Monkey\Functions;

/**
 * WordPress's text functions with their real effect. Replaced by "return the argument", they hide
 * a value slashed or unslashed once too often, which loses the backslashes of a pushed file.
 */
trait FakesWordPressText
{
    private function fakeWordPressText(): void
    {
        Functions\when('wp_slash')->alias(self::slash(...));
        Functions\when('wp_unslash')->alias(self::unslash(...));
        Functions\when('wp_specialchars_decode')->alias(
            static fn(string $text): string => htmlspecialchars_decode($text, ENT_NOQUOTES),
        );
    }

    // Strings only, at any depth, like WordPress.
    private static function slash(mixed $value): mixed
    {
        if (is_array($value)) {
            return array_map(self::slash(...), $value);
        }

        return is_string($value) ? addslashes($value) : $value;
    }

    private static function unslash(mixed $value): mixed
    {
        if (is_array($value)) {
            return array_map(self::unslash(...), $value);
        }

        return is_string($value) ? stripslashes($value) : $value;
    }
}
