<?php

declare(strict_types=1);

namespace Loopress\Logs;

use Loopress\Shared\Profiler;

/**
 * The SQL side of a profiled request: which queries repeat, by their shape (never a value), and in
 * debug mode how long each takes and what runs it.
 */
final class SqlQueries
{
    // When debug mode ends, a Unix timestamp. It ends by itself: SAVEQUERIES keeps every query and
    // its backtrace in memory, not something to forget on a live site.
    public const string DEBUG_OPTION = 'loopress_profile_debug_until';

    public const int DEBUG_SECONDS = 15 * 60;

    private const int MAX_ROWS = 5;

    // ponytail: shapes past this many in one request are not counted, a long cron could build
    // thousands. Raise it if a real log misses an obvious repeat.
    private const int MAX_TRACKED_SHAPES = 500;

    /** @var array<string, int> how many times each query shape ran */
    private static array $shapes = [];

    // SAVEQUERIES turned on here, by debug mode, rather than by the site.
    private static bool $debugging = false;

    // wpdb checks SAVEQUERIES at each query, so it can be turned on now, for the queries to come.
    public static function startDebugging(): void
    {
        if (defined('SAVEQUERIES') || self::debugUntil() === null) {
            return;
        }

        define('SAVEQUERIES', true);
        self::$debugging = true;
        Profiler::timeQueriesFromNow();
    }

    // Null when debug mode is off or over.
    public static function debugUntil(): ?int
    {
        $until = get_option(self::DEBUG_OPTION, 0);
        $until = is_numeric($until) ? (int) $until : 0;

        return $until > time() ? $until : null;
    }

    // The site sets SAVEQUERIES itself, on or off: debug mode then changes nothing.
    public static function debugLocked(): bool
    {
        return defined('SAVEQUERIES') && !self::$debugging;
    }

    /**
     * @param mixed $query
     * @return mixed
     *
     * @psalm-api a WordPress filter callback
     */
    public static function count($query)
    {
        if (is_string($query) && $query !== '') {
            $shape = self::shape($query);
            if (isset(self::$shapes[$shape]) || count(self::$shapes) < self::MAX_TRACKED_SHAPES) {
                self::$shapes[$shape] = (self::$shapes[$shape] ?? 0) + 1;
            }
        }

        return $query;
    }

    /**
     * A query with each value replaced by `?`: the same query run for 44 posts is one shape, and
     * no email or token reaches the log. Values are found in one left-to-right pass, so a quote
     * inside a comment or a `name` can't shift where a string starts. A string cut short by the
     * length cap is a value up to the end. So is one holding a backslash then a quote: that quote
     * ends the string or not depending on MySQL's NO_BACKSLASH_ESCAPES, and a wrong guess would
     * write the next value.
     */
    public static function shape(string $query): string
    {
        $shape = preg_replace(
            [
                '~`[^`]*+`(*SKIP)(*FAIL)|/\*.*?(?:\*/|$)|(?:--\s|\#)[^\n]*+|\'(?:[^\'\\\\]|\\\\[^\']|\'\')*+(?:\'|\\\\?$|\\\\\'.*)|"(?:[^"\\\\]|\\\\[^"]|"")*+(?:"|\\\\?$|\\\\".*)|\b0x[0-9a-f]+\b|\b0b[01]+\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b~is',
                '~\s+~',
                // IN (1, 2, 3) and VALUES (1, 2), (3, 4): the number of values isn't the shape.
                '~\(\s?\?(?:\s?,\s?\?)+\s?\)~',
                '~\(\?\)(?:\s?,\s?\(\?\))+~',
            ],
            ['?', ' ', '(?)', '(?)'],
            substr($query, 0, 4000),
        );

        // Null when the pattern fails: say so rather than write the query as is.
        return $shape === null ? '(unreadable query)' : substr(trim($shape), 0, 300);
    }

    /**
     * The queries worth a look: those that ran more than once, most repeated first. With
     * SAVEQUERIES, the costliest instead, with their time and the code that ran them first.
     *
     * @return list<array{query: string, count: int, ms?: float, caller?: string}>
     */
    public static function worthALook(): array
    {
        /** @var \wpdb|null $wpdb */
        global $wpdb;
        if (!Profiler::savesQueries() || $wpdb === null) {
            $repeated = array_filter(self::$shapes, static fn(int $count): bool => $count > 1);
            arsort($repeated);

            $rows = [];
            foreach (array_slice($repeated, 0, self::MAX_ROWS, true) as $shape => $count) {
                $rows[] = ['query' => (string) $shape, 'count' => $count];
            }

            return $rows;
        }

        $timed = [];
        foreach ($wpdb->queries as $query) {
            $shape = self::shape($query[0]);
            $row   = $timed[$shape] ?? ['count' => 0, 'time' => 0.0, 'caller' => self::caller($query[2])];
            ++$row['count'];
            $row['time'] += $query[1];
            $timed[$shape] = $row;
        }
        uasort($timed, static fn(array $a, array $b): int => $b['time'] <=> $a['time']);

        $rows = [];
        foreach (array_slice($timed, 0, self::MAX_ROWS, true) as $shape => $row) {
            $rows[] = ['query' => (string) $shape, 'count' => $row['count'], 'ms' => round($row['time'] * 1000.0, 1), 'caller' => $row['caller']];
        }

        return $rows;
    }

    // The last calls of WordPress's backtrace, enough to recognise a plugin, without the
    // profiler's own. A closure is named after its file: the path is cut to its last folders.
    private static function caller(string $backtrace): string
    {
        $calls = array_filter(explode(', ', $backtrace), static fn(string $call): bool => !str_contains($call, Profiler::class));

        $caller = str_replace([WP_CONTENT_DIR . '/', ABSPATH], '', implode(' > ', array_slice($calls, -5)));

        // Still absolute: a plugin symlinked from elsewhere.
        return preg_replace('~\{closure:/[^}]*?((?:[^/}]+/){0,2}[^/}]+)\}~', '{closure:$1}', $caller) ?? '';
    }
}
