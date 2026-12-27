<?php

declare(strict_types=1);

namespace Loopress\Tests\Unit\Menu;

use Loopress\Menu\MenuItemMatcher;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class MenuItemMatcherTest extends TestCase
{
    // An item is [key, target, content, parent]: the file's keys start at 1, the site's at 101.
    /** @return array<string, array{list<array{int, string, string, 3?: int}>, list<array{int, string, string, 3?: int}>, array<int, int>}> */
    public static function menus(): array
    {
        return [
            'nothing changed' => [
                [[1, '/a', 'A'], [2, '/b', 'B', 1]],
                [[101, '/a', 'A'], [102, '/b', 'B', 101]],
                [1 => 101, 2 => 102],
            ],
            'an item renamed, its child with it' => [
                [[1, '/a', 'New'], [2, '/b', 'B', 1]],
                [[101, '/a', 'A'], [102, '/b', 'B', 101]],
                [1 => 101, 2 => 102],
            ],
            'an item moved under another one' => [
                [[1, '/b', 'B'], [2, '/a', 'A', 1]],
                [[101, '/a', 'A'], [102, '/b', 'B']],
                [1 => 102, 2 => 101],
            ],
            'an item moved and renamed' => [
                [[1, '/b', 'B'], [2, '/a', 'New', 1]],
                [[101, '/a', 'A'], [102, '/b', 'B']],
                [1 => 102, 2 => 101],
            ],
            'one added, one removed' => [
                [[1, '/new', 'New'], [2, '/a', 'A']],
                [[101, '/a', 'A'], [102, '/old', 'Old']],
                [2 => 101],
            ],
            'two items to the same page, swapped' => [
                [[1, '/a', 'Sale'], [2, '/a', 'Offers']],
                [[101, '/a', 'Offers'], [102, '/a', 'Sale']],
                [1 => 102, 2 => 101],
            ],
            'two items to the same page, the first removed' => [
                [[1, '/a', 'Sale']],
                [[101, '/a', 'Offers'], [102, '/a', 'Sale']],
                [1 => 102],
            ],
            'two items to the same page, both renamed in place' => [
                [[1, '/a', 'New 1'], [2, '/x', 'X'], [3, '/a', 'New 2']],
                [[101, '/a', 'Offers'], [102, '/x', 'X'], [103, '/a', 'Sale']],
                [1 => 101, 2 => 102, 3 => 103],
            ],
            'two items to the same page, both renamed and moved: no telling which is which' => [
                [[1, '/x', 'X'], [2, '/a', 'New 1'], [3, '/a', 'New 2']],
                [[101, '/a', 'Offers'], [102, '/x', 'X'], [103, '/a', 'Sale']],
                [1 => 102],
            ],
            'two items to the same page, one renamed and the other removed: no telling which' => [
                [[1, '/a', 'New']],
                [[101, '/a', 'Offers'], [102, '/a', 'Sale']],
                [],
            ],
            'two identical items, one removed: no telling which' => [
                [[1, '/a', 'A']],
                [[101, '/a', 'A'], [102, '/a', 'A']],
                [],
            ],
            'two identical items, one inserted before them' => [
                [[1, '/new', 'New'], [2, '/a', 'A'], [3, '/a', 'A']],
                [[101, '/a', 'A'], [102, '/a', 'A']],
                [2 => 101, 3 => 102],
            ],
            'two identical items told apart by their children, swapped' => [
                [[1, '#', 'Menu'], [2, '/b', 'B', 1], [3, '#', 'Menu'], [4, '/a', 'A', 3]],
                [[101, '#', 'Menu'], [102, '/a', 'A', 101], [103, '#', 'Menu'], [104, '/b', 'B', 103]],
                [1 => 103, 2 => 104, 3 => 101, 4 => 102],
            ],
            'the same item under two parents, one removed' => [
                [[1, '/p', 'P'], [2, '/q', 'Q'], [3, '/a', 'A', 2]],
                [[101, '/p', 'P'], [102, '/a', 'A', 101], [103, '/q', 'Q'], [104, '/a', 'A', 103]],
                [1 => 101, 2 => 103, 3 => 104],
            ],
            'an item under a parent that is new' => [
                [[1, '/new', 'New'], [2, '/a', 'A', 1]],
                [[101, '/a', 'A']],
                [2 => 101],
            ],
            'items of the site that are each other\'s parent' => [
                [[1, '/a', 'A']],
                [[101, '/a', 'A', 102], [102, '/b', 'B', 101]],
                [],
            ],
            'an empty file' => [[], [[101, '/a', 'A']], []],
        ];
    }

    /**
     * @param list<array{int, string, string, 3?: int}> $file
     * @param list<array{int, string, string, 3?: int}> $site
     * @param array<int, int> $expected
     */
    #[DataProvider('menus')]
    public function test_it_matches_what_it_can_tell_apart(array $file, array $site, array $expected): void
    {
        $matches = MenuItemMatcher::match(self::items($file), self::items($site));
        ksort($matches);

        $this->assertSame($expected, $matches);
    }

    /**
     * @param list<array{int, string, string, 3?: int}> $items
     * @return array<int, array{parent: int, target: string, content: string}>
     */
    private static function items(array $items): array
    {
        $byKey = [];
        foreach ($items as $item) {
            $byKey[$item[0]] = ['parent' => $item[3] ?? 0, 'target' => $item[1], 'content' => $item[2]];
        }

        return $byKey;
    }
}
