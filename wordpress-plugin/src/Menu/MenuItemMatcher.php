<?php

declare(strict_types=1);

namespace Loopress\Menu;

// Finds which items of the pushed file are items the menu already has, so a push updates them in
// place: their id, and the data other plugins attached to it (an icon, a mega menu), stay.
//
// The file holds no id, so an item is recognized by what it links to, then by its own fields and its
// place. When several items could be the same one, none is matched: a wrong match would give an
// icon to the wrong item, an unmatched item is only created again.
/**
 * @phpstan-type Item array{parent: int, target: string, content: string}
 * @phpstan-type Node array{parent: int, target: string, content: string, tree: string, rank: int}
 */
final class MenuItemMatcher
{
    // The strongest evidence first. `tree` is the item with everything under it.
    private const array PASSES = [
        ['parent', 'tree'],
        ['tree'],
        ['parent', 'target', 'content'],
        ['target', 'content'],
        ['parent', 'target'],
        ['target'],
    ];

    /**
     * Both lists hold siblings in order, keyed by a non-zero int that `parent` refers to (0: top level).
     *
     * @param array<int, Item> $wanted
     * @param array<int, Item> $existing
     * @return array<int, int> wanted key => existing key
     */
    public static function match(array $wanted, array $existing): array
    {
        $wanted   = self::nodes($wanted);
        $existing = self::nodes($existing);
        $matches  = [0 => 0];

        // A match gives its children a known parent: back to the strongest evidence after each one.
        do {
            $found = [];
            foreach (self::PASSES as $fields) {
                $found = self::pairs($fields, array_diff_key($wanted, $matches), array_diff_key($existing, array_flip($matches)), $matches);
                if ($found !== []) {
                    $matches += $found;
                    break;
                }
            }
        } while ($found !== []);

        unset($matches[0]);

        return $matches;
    }

    /**
     * @param list<string> $fields
     * @param array<int, Node> $wanted
     * @param array<int, Node> $existing
     * @param array<int, int> $matches
     * @return array<int, int>
     */
    private static function pairs(array $fields, array $wanted, array $existing, array $matches): array
    {
        $byParent = in_array('parent', $fields, true);

        $wantedGroups = [];
        foreach ($wanted as $key => $node) {
            if ($byParent && !isset($matches[$node['parent']])) {
                continue; // its parent is not matched (yet)
            }

            $node['parent'] = $matches[$node['parent']] ?? 0;
            $wantedGroups[self::evidence($fields, $node)][$key] = $node['rank'];
        }

        $existingGroups = [];
        foreach ($existing as $key => $node) {
            $existingGroups[self::evidence($fields, $node)][$key] = $node['rank'];
        }

        $pairs = [];
        foreach ($wantedGroups as $evidence => $candidates) {
            $others = $existingGroups[$evidence] ?? [];
            if (count($candidates) !== count($others)) {
                continue;
            }

            // Several on both sides under one parent: only their place tells them apart. It does
            // when they are the same down to their children, or when none of them moved.
            $sameOrder = $byParent && (in_array('tree', $fields, true) || array_values($candidates) === array_values($others));
            if (count($candidates) === 1 || $sameOrder) {
                $pairs += array_combine(array_keys($candidates), array_keys($others));
            }
        }

        return $pairs;
    }

    /**
     * @param list<string> $fields
     * @param Node $node
     */
    private static function evidence(array $fields, array $node): string
    {
        return implode("\0", array_intersect_key($node, array_flip($fields)));
    }

    /**
     * @param array<int, Item> $items
     * @return array<int, Node> an item no top-level item leads to is left out
     */
    private static function nodes(array $items): array
    {
        $children = [];
        foreach ($items as $key => $item) {
            $children[$item['parent']][] = $key;
        }

        $nodes = [];
        self::addNodes(0, $items, $children, $nodes);

        return $nodes;
    }

    /**
     * @param array<int, Item> $items
     * @param array<int, list<int>> $children
     * @param array<int, Node> $nodes
     * @return string the children of `$parentKey`, as one comparable value
     */
    private static function addNodes(int $parentKey, array $items, array $children, array &$nodes): string
    {
        $trees = [];
        foreach ($children[$parentKey] ?? [] as $rank => $key) {
            $item        = $items[$key];
            $under       = self::addNodes($key, $items, $children, $nodes);
            $tree        = hash('sha256', implode("\0", [$item['target'], $item['content'], $under]));
            $nodes[$key] = [...$item, 'tree' => $tree, 'rank' => $rank];
            $trees[]     = $tree;
        }

        return implode(' ', $trees);
    }
}
