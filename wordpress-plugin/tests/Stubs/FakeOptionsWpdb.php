<?php

declare(strict_types=1);

namespace Loopress\Tests\Stubs;

use Loopress\Shared\Narrow;

// Minimal in-memory stand-in for $wpdb, used only by OptionsServiceTest for the raw SQL
// OptionsService issues to read autoload and enumerate option names (get_option()/update_
// option()/delete_option() cover everything else and are stubbed via Brain\Monkey instead).
class FakeOptionsWpdb
{
    public string $options = 'wp_options';

    /** @var array<string, string> option_name => autoload */
    public array $rows = [];

    public function prepare(string $query, mixed ...$args): string
    {
        $i = 0;

        return (string) preg_replace_callback(
            '/%s/',
            static function () use (&$i, $args): string {
                return "'" . addslashes(Narrow::string($args[$i++])) . "'";
            },
            $query,
        );
    }

    public function esc_like(string $text): string
    {
        return addcslashes($text, '_%\\');
    }

    /**
     * Applies the query's own NOT LIKE conditions and ORDER BY, like MySQL: a wrong pattern or a
     * missing clause shows in the rows.
     *
     * @return array<int, array<string, string>>
     */
    public function get_results(string $query, string $output = 'ARRAY_A'): array
    {
        if (!str_starts_with($query, "SELECT option_name, autoload FROM {$this->options} WHERE ")) {
            return [];
        }

        preg_match_all("/option_name NOT LIKE '([^']*)'/", $query, $matches);
        $excluded = array_map(self::likeToRegex(...), $matches[1]);

        $rows = $this->rows;
        if (str_ends_with($query, ' ORDER BY option_name')) {
            ksort($rows);
        }

        $results = [];
        foreach ($rows as $name => $autoload) {
            foreach ($excluded as $pattern) {
                if (preg_match($pattern, (string) $name) === 1) {
                    continue 2;
                }
            }

            $results[] = ['option_name' => (string) $name, 'autoload' => $autoload];
        }

        return $results;
    }

    // \% and \_ are literal, a bare % is any text and a bare _ any character.
    private static function likeToRegex(string $quoted): string
    {
        $regex = preg_replace_callback(
            '/\\\\(.)|(%)|(_)|(.)/s',
            static fn(array $m): string => match ($m[0]) {
                '%'     => '.*',
                '_'     => '.',
                default => preg_quote($m[1] !== '' ? $m[1] : $m[0], '/'),
            },
            stripslashes($quoted),
        );

        return "/^{$regex}$/s";
    }

    public function get_var(string $query): ?string
    {
        foreach ($this->rows as $name => $autoload) {
            if (str_contains($query, "= '{$name}'")) {
                return $autoload;
            }
        }

        return null;
    }
}
