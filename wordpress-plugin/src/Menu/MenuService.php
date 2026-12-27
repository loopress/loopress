<?php

declare(strict_types=1);

namespace Loopress\Menu;

use Loopress\Shared\AmbiguousPostSlugException;
use Loopress\Shared\InvalidRequestException;
use Loopress\Shared\Narrow;
use Loopress\Shared\PostByPath;
use Loopress\Shared\Revision;
use Loopress\Shared\StaleRevisionException;

// Syncs WordPress nav menus (a `nav_menu` term plus its `nav_menu_item` posts) as a portable
// tree, and the active theme's menu locations (a `nav_menu_locations` theme_mod).
//
// The one hard problem here: `_menu_item_object_id` is a post/term ID, and IDs are never the
// same across two WordPress installs. Pushing them raw would silently point a menu link at
// whatever unrelated content happens to own that ID on the target site. So every item is
// exported and resolved by identity instead: `object` (a post type or taxonomy slug) plus
// `objectSlug` (that post's/term's own slug): resolve by slug, never by raw id. `custom` items
// (a raw URL) have no target to resolve, they round-trip untouched.
//
// A menu item's own post ID has no natural, human-meaningful identity across environments either
// (unlike ACF's `key` or a post's `slug`), so a menu is synced as one atomic unit: `upsertMenu()`
// resolves and validates the whole incoming tree first (no writes yet, so a bad item aborts before
// anything is touched). Then the items the menu already has are recognized (MenuItemMatcher) and
// updated in place, the others are created, and those no longer in the file are deleted.
class MenuService
{
    private const array SUPPORTED_ITEM_TYPES = ['post_type', 'taxonomy', 'custom'];

    // The meta wp_update_nav_menu_item() writes itself: any other belongs to another plugin.
    private const array ITEM_META = [
        '_menu_item_classes',
        '_menu_item_menu_item_parent',
        '_menu_item_object',
        '_menu_item_object_id',
        '_menu_item_orphaned',
        '_menu_item_target',
        '_menu_item_type',
        '_menu_item_url',
        '_menu_item_xfn',
    ];

    /** @return array<int, array<string, mixed>> */
    public function listMenus(): array
    {
        return array_values(array_map(fn(\WP_Term $menu): array => $this->exportMenu($menu), wp_get_nav_menus()));
    }

    // Not wp_get_nav_menu_object(): it also matches a term ID and a menu's name, so pushing or
    // deleting `footer` would hit the menu `footer-menu` named "Footer".
    private function menuBySlug(string $slug): ?\WP_Term
    {
        $menu = get_term_by('slug', $slug, 'nav_menu');

        return $menu instanceof \WP_Term ? $menu : null;
    }

    // WordPress stores a term name HTML-encoded (`R&amp;D`), the project file holds the name as typed.
    private function nameOf(\WP_Term $menu): string
    {
        return wp_specialchars_decode($menu->name);
    }

    /** @return array<string, mixed>|null */
    public function getMenu(string $slug): ?array
    {
        $menu = $this->menuBySlug($slug);

        return $menu instanceof \WP_Term ? $this->exportMenu($menu) : null;
    }

    /**
     * Creates the menu if `$slug` doesn't exist yet (the slug is set explicitly, never derived
     * from `$name`, so the identity this method is called with is the identity it keeps), or
     * updates its name and its items otherwise. The slug itself is permanent, like
     * ACF's `key`: there is no rename here, only create or update-in-place.
     *
     * @param array<int, mixed> $items
     * @param string|null $expectedRevision When given, the write is refused unless it
     *        still matches the menu's current revision (name + items), i.e. nothing else changed
     *        it since the caller last read it via getMenu(). This is optimistic concurrency
     *        control (a check immediately followed by the write, both within this one request),
     *        not a database-level atomic compare-and-swap: it closes the far larger window
     *        between an MCP tool's preview and its confirmed call down to this single request's
     *        own execution time, not to mathematically zero.
     * @return array<string, mixed>
     */
    public function upsertMenu(string $slug, string $name, array $items, ?string $expectedRevision = null): array
    {
        // Resolved (and every custom-URL warning collected) before any write happens: an item
        // this environment can't resolve must abort the whole push, not leave the menu half
        // written.
        $warnings = [];
        $resolved = $this->resolveItems($items, $warnings);

        if ($expectedRevision !== null) {
            $this->assertRevisionMatches($slug, $expectedRevision);
        }

        $menu = $this->menuBySlug($slug);
        if (!$menu instanceof \WP_Term) {
            // wp_slash() here and below: these functions unslash their input.
            $menuId = wp_insert_term(wp_slash($name), 'nav_menu', ['slug' => $slug]);
            if (is_wp_error($menuId)) {
                throw new MenuException(esc_html("Could not create menu \"{$slug}\": " . $menuId->get_error_message()));
            }

            $menuId = (int) $menuId['term_id'];
        } else {
            $menuId = (int) $menu->term_id;
            if ($this->nameOf($menu) !== $name) {
                $updated = wp_update_term($menuId, 'nav_menu', ['name' => wp_slash($name)]);
                if (is_wp_error($updated)) {
                    throw new MenuException(esc_html("Could not rename menu \"{$slug}\": " . $updated->get_error_message()));
                }
            }
        }

        $this->writeItems($menuId, $resolved);

        $export = $this->getMenu($slug);
        if ($export === null) {
            throw new MenuException(esc_html("Failed to read back menu \"{$slug}\" after writing it."));
        }

        if ($warnings !== []) {
            $existingWarnings = $export['warnings'] ?? null;
            $existingWarnings = is_array($existingWarnings) ? $existingWarnings : [];
            $export['warnings'] = [...$warnings, ...$existingWarnings];
        }

        return $export;
    }

    public function deleteMenu(string $slug): bool
    {
        $menu = $this->menuBySlug($slug);
        if (!$menu instanceof \WP_Term) {
            return false;
        }

        return true === wp_delete_nav_menu($menu->term_id);
    }

    // ── Locations (a theme_mod: scoped to whichever theme is active when this runs, the same
    // scoping WordPress itself applies to every get_theme_mod()/set_theme_mod() call) ────────

    /** @return array<string, null|string> location => menu slug, every registered location included */
    public function getLocations(): array
    {
        $registered = get_registered_nav_menus();
        $assigned   = get_nav_menu_locations();

        $result = [];
        foreach (array_keys($registered) as $location) {
            $menuId = (int) ($assigned[$location] ?? 0);
            $result[(string) $location] = $menuId !== 0 ? $this->slugForMenuId($menuId) : null;
        }

        return $result;
    }

    /**
     * @param array<string, mixed> $mapping location => menu slug, or null to unassign it
     * @return array<string, null|string>
     */
    public function setLocations(array $mapping): array
    {
        $registered = get_registered_nav_menus();
        $current    = get_nav_menu_locations();

        foreach ($mapping as $location => $slug) {
            if (!array_key_exists($location, $registered)) {
                throw new InvalidRequestException(esc_html(
                    "\"{$location}\" is not a registered nav menu location for the active theme.",
                ));
            }

            if ($slug === null) {
                unset($current[$location]);
                continue;
            }

            if (!is_string($slug) || $slug === '') {
                throw new InvalidRequestException(esc_html("Location \"{$location}\" must map to a menu slug string or null."));
            }

            $menu = $this->menuBySlug($slug);
            if (!$menu instanceof \WP_Term) {
                throw new InvalidRequestException(esc_html(
                    "No menu with slug \"{$slug}\" was found. Push the menu itself before assigning it to a location.",
                ));
            }

            $current[$location] = $menu->term_id;
        }

        set_theme_mod('nav_menu_locations', $current);

        return $this->getLocations();
    }

    private function slugForMenuId(int $menuId): ?string
    {
        $menu = wp_get_nav_menu_object($menuId);

        // A location can point at a menu that was since deleted; reported the same as "unset"
        // rather than guessing, there is nothing stable left to report.
        return $menu instanceof \WP_Term ? $menu->slug : null;
    }

    // ── Export (read) ──────────────────────────────────────────────────────────────────────

    // Not wp_get_nav_menu_items(): outside wp-admin it drops every item whose target is trashed or
    // missing, so nothing would warn about them and their children would move up a level.
    /** @return list<\WP_Post> every item of the menu, in order */
    private function itemsOf(int $menuId): array
    {
        $items = get_posts([
            'post_type'   => 'nav_menu_item',
            'post_status' => 'publish',
            'numberposts' => -1,
            'orderby'     => 'menu_order',
            'order'       => 'ASC',
            'tax_query'   => [['taxonomy' => 'nav_menu', 'field' => 'term_id', 'terms' => $menuId]], // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_tax_query -- the items of one menu, the query wp_get_nav_menu_items() runs
        ]);
        usort($items, static fn(\WP_Post $a, \WP_Post $b): int => $a->menu_order <=> $b->menu_order);

        return $items;
    }

    /** @return array<string, mixed> */
    private function exportMenu(\WP_Term $menu): array
    {
        $warnings = [];
        $items    = $this->itemsOf((int) $menu->term_id);

        // Every item's raw parent id, and its exported node (or null if skipped), computed for
        // the whole menu up front: a skipped item's raw parent is still needed below to reparent
        // ITS OWN supported children, even though the skipped item itself never appears in the
        // exported tree.
        $rawParentOf = [];
        $exported    = [];
        foreach ($items as $item) {
            $rawParentOf[$item->ID] = $this->parentOf($item->ID);
            $exported[$item->ID]    = $this->exportItem($item, $warnings);
        }

        $parents  = $this->exportedParents($rawParentOf, $exported);
        $byParent = [];
        foreach ($items as $position => $item) {
            $node = $exported[$item->ID];
            if ($node === null) {
                continue; // a dangling/unsupported item, warned about, not exported itself
            }

            // The position in the ordered list, not menu_order: two items can share one.
            $byParent[$parents[$item->ID]][$position] = $node;
        }

        $items = $this->buildTree(0, $byParent);

        return [
            'items'    => $items,
            'name'     => $this->nameOf($menu),
            // A content hash of everything a write actually changes (name and items, see
            // upsertMenu()), opaque to callers, only ever compared for equality (see
            // upsertMenu()'s $expectedRevision). `slug` and `warnings` are deliberately left out:
            // the slug is the menu's permanent identity, never something a write changes, and
            // warnings are derived/informational only, not menu content.
            'revision' => $this->revisionOf($this->nameOf($menu), $items),
            'slug'     => $menu->slug,
            'warnings' => $warnings,
        ];
    }

    /**
     * A supported item whose direct parent was skipped is reparented to the nearest still-exported
     * ancestor (walking up the *raw* parent chain) instead of becoming unreachable from the top.
     *
     * @param array<int, int> $rawParentOf
     * @param array<int, array<string, mixed>|null> $exported null for a skipped item
     * @return array<int, int> item id => id of the item it is exported under, 0 at the top level
     */
    private function exportedParents(array $rawParentOf, array $exported): array
    {
        $parents = [];
        foreach ($rawParentOf as $itemId => $parentId) {
            $walked = []; // hidden items can point at each other: stop there, at the top level
            while ($parentId !== 0 && ($exported[$parentId] ?? null) === null) {
                if (isset($walked[$parentId])) {
                    $parentId = 0;
                    break;
                }

                $walked[$parentId] = true;
                $parentId = $rawParentOf[$parentId] ?? 0;
            }

            $parents[$itemId] = $parentId;
        }

        return $parents;
    }

    /**
     * wp_json_encode() over a raw json_encode() call: house style (see e.g.
     * LoopressEnvironment.php), and it normalizes key order the same way on every read, unlike a
     * serialized-bytes comparison. sha256, not md5: a plain change-detection tag, never a
     * security control, but sha256 is exactly as cheap here and doesn't trip a "weak hashing
     * algorithm" scanner finding.
     *
     * @param array<int, array<string, mixed>> $items
     */
    private function revisionOf(string $name, array $items): string
    {
        return Revision::of(['items' => $items, 'name' => $name]);
    }

    /**
     * @param array<int, array<int, array<string, mixed>>> $byParent parent item post ID =>
     *        (menu_order => exported node, its own `children` not yet filled in)
     * @return array<int, array<string, mixed>>
     */
    private function buildTree(int $parentId, array $byParent): array
    {
        if (!isset($byParent[$parentId])) {
            return [];
        }

        ksort($byParent[$parentId]);

        $nodes = [];
        foreach ($byParent[$parentId] as $node) {
            $node['children'] = $this->buildTree(Narrow::int($node['_id'] ?? 0), $byParent);
            unset($node['_id']);
            $nodes[] = $node;
        }

        return $nodes;
    }

    /**
     * @param array<int, string> $warnings
     * @return array<string, mixed>|null
     */
    private function exportItem(\WP_Post $item, array &$warnings): ?array
    {
        $type = Narrow::string(get_post_meta($item->ID, '_menu_item_type', true));

        $node = [
            '_id'         => $item->ID,
            'children'    => [],
            'classes'     => $this->exportClasses($item->ID),
            'description' => $this->descriptionOf($item),
            'object'      => null,
            'objectSlug'  => null,
            'target'      => Narrow::string(get_post_meta($item->ID, '_menu_item_target', true)),
            'title'       => (string) $item->post_title,
            'type'        => $type,
            'url'         => null,
            'xfn'         => Narrow::string(get_post_meta($item->ID, '_menu_item_xfn', true)),
        ];

        if ($type === 'custom') {
            $node['url'] = Narrow::string(get_post_meta($item->ID, '_menu_item_url', true));
            return $node;
        }

        // Every SUPPORTED_ITEM_TYPES entry except 'custom' (already handled and returned above).
        if (!in_array($type, ['post_type', 'taxonomy'], true)) {
            // A type Loopress doesn't resolve by identity (e.g. `post_type_archive`, or one a
            // third-party plugin adds): exported as a warning, not guessed at or silently
            // dropped, and never round-tripped through push (see resolveItems()).
            $warnings[] = "Menu item {$item->ID} has an unsupported type \"{$type}\" and was skipped. Only post_type, taxonomy, and custom items are synced.";
            return null;
        }

        $object   = Narrow::string(get_post_meta($item->ID, '_menu_item_object', true));
        $objectId = Narrow::int(get_post_meta($item->ID, '_menu_item_object_id', true));

        $trashed = $type === 'post_type' ? $this->trashedPostSlug($objectId, $object) : null;
        if ($trashed !== null) {
            $warnings[] = "Menu item {$item->ID} links to \"{$trashed}\" ({$object}), which is in the trash: the site hides the item until it is restored.";
        }

        $slug = $trashed ?? ($type === 'post_type' ? $this->postSlug($objectId, $object) : $this->termSlug($objectId, $object));
        if ($slug === null) {
            $warnings[] = "Menu item {$item->ID} ({$type}/{$object}) references object id {$objectId}, which no longer exists or has an unregistered post type, and was skipped.";
            return null;
        }

        $node['object']     = $object;
        $node['objectSlug'] = $slug;

        return $node;
    }

    // wp_update_nav_menu_item() writes menu-item-description to post_content, not post_excerpt (that
    // holds menu-item-attr-title instead, which this plugin doesn't sync), confirmed against
    // wp-includes/nav-menu.php's own $post array. Core saves an empty description on a post or term
    // item as a single space, read back as "" so a pushed `"description": ""` doesn't show as drift
    // forever.
    private function descriptionOf(\WP_Post $item): string
    {
        return $item->post_content === ' ' ? '' : (string) $item->post_content;
    }

    private function postSlug(int $postId, string $postType): ?string
    {
        $post = get_post($postId);

        // The full path for a child page (`account/profile`), what resolveObjectId() resolves.
        // An unregistered type no longer reads as hierarchical: a child page's path would lose its
        // parents, and could name another post on push.
        return post_type_exists($postType) && $post instanceof \WP_Post && $post->post_type === $postType && $post->post_status !== 'trash' ? PostByPath::pathOf($post) : null;
    }

    // A trashed target keeps its item (hidden by WordPress until it is restored) and its place in
    // the tree. Null when the path would resolve to another post on push: the item is then skipped.
    private function trashedPostSlug(int $postId, string $postType): ?string
    {
        $post = get_post($postId);
        if (!post_type_exists($postType) || !$post instanceof \WP_Post || $post->post_type !== $postType || $post->post_status !== 'trash') {
            return null;
        }

        $path = PostByPath::trashedPathOf($post);
        try {
            return $path !== '' && $this->findTarget($path, $postType)?->ID === $post->ID ? $path : null;
        } catch (AmbiguousPostSlugException) {
            return null;
        }
    }

    // A live post always wins over a trashed one.
    private function findTarget(string $path, string $postType): ?\WP_Post
    {
        return PostByPath::find($path, $postType) ?? PostByPath::findTrashed($path, $postType);
    }

    private function termSlug(int $termId, string $taxonomy): ?string
    {
        $term = get_term($termId, $taxonomy);

        return $term instanceof \WP_Term ? $term->slug : null;
    }

    /** @return array<int, string> */
    private function exportClasses(int $itemId): array
    {
        $raw = get_post_meta($itemId, '_menu_item_classes', true);
        // wp_update_nav_menu_item() stores this meta as one array element per class (it explodes
        // the incoming space-separated string itself before saving), confirmed against
        // wp-includes/nav-menu.php's own update_post_meta() call, not a single joined string.
        $classes = is_array($raw) ? array_map(Narrow::string(...), $raw) : [];

        return array_values(array_filter($classes, fn(string $className): bool => $className !== ''));
    }

    // ── Resolve + apply (write) ────────────────────────────────────────────────────────────

    // Covers both fields a write actually changes (see upsertMenu()): a revision read before a
    // name-only rename would otherwise still match after it, letting a later push with a stale
    // revision silently overwrite that intervening rename once the items change too.
    private function assertRevisionMatches(string $slug, string $expectedRevision): void
    {
        $current = $this->getMenu($slug);
        // getMenu()'s return type is only documented as array<string, mixed> (like the rest of
        // this file), so 'revision' isn't statically known to be a string here even though
        // revisionOf() always sets it: is_string() below is a real (if always-true at runtime)
        // narrowing, not dead code, the same defensive shape OptionsService avoids by typing its
        // own getOption() return more precisely.
        $currentRevision = $current['revision'] ?? null;
        $currentRevision = is_string($currentRevision) ? $currentRevision : null;

        if (!Revision::matches($currentRevision, $expectedRevision)) {
            $found = $currentRevision === null ? 'it no longer exists' : "its revision is now \"{$currentRevision}\"";
            // phpcs:disable WordPress.Security.EscapeOutput.ExceptionNotEscaped -- JSON for the CLI, never HTML: esc_html() would print &quot; (see phpcs.xml.dist).
            throw new StaleRevisionException(
                "\"{$slug}\" changed on WordPress since it was last read (expected revision \"{$expectedRevision}\", but {$found}). " .
                    'Re-read the menu and try again.',
            );
            // phpcs:enable WordPress.Security.EscapeOutput.ExceptionNotEscaped
        }
    }

    /**
     * Validates and resolves a whole item tree with no side effects: every post_type/taxonomy
     * item's `object`/`objectSlug` must resolve to real, existing content on this environment,
     * and every item's `type` must be one Loopress round-trips (see SUPPORTED_ITEM_TYPES).
     * Throws immediately on the first problem, so writeItems() never runs against a
     * partially-invalid tree. `custom` items whose URL points off-environment aren't blocked,
     * only warned about: a menu can
     * legitimately link off-site, this is just a nudge to check that was intentional before
     * syncing the same menu to another environment.
     *
     * `$items` is only documented as `array<int, mixed>`, not a nested array shape: it comes
     * straight from JSON-decoded request input, so a non-array element is a real possibility
     * the is_array() check below actually has to handle, not dead code.
     *
     * @param array<int, mixed> $items
     * @param array<int, string> $warnings
     * @return array<int, array{args: array<string, mixed>, children: array<int, mixed>}>
     */
    private function resolveItems(array $items, array &$warnings): array
    {
        $resolved = [];
        foreach ($items as $position => $item) {
            if (!is_array($item)) {
                throw new MenuException(esc_html('Every menu item must be an object.'));
            }

            $type = Narrow::string($item['type'] ?? '');
            if (!in_array($type, self::SUPPORTED_ITEM_TYPES, true)) {
                throw new MenuException(esc_html(
                    "Menu item type \"{$type}\" is not supported. Use one of: " . implode(', ', self::SUPPORTED_ITEM_TYPES) . '.',
                ));
            }

            $args = [
                'menu-item-classes'     => implode(' ', array_map(Narrow::string(...), (array) ($item['classes'] ?? []))),
                'menu-item-description' => Narrow::string($item['description'] ?? ''),
                'menu-item-position'    => $position + 1,
                'menu-item-status'      => 'publish',
                'menu-item-target'      => Narrow::string($item['target'] ?? ''),
                'menu-item-title'       => Narrow::string($item['title'] ?? ''),
                'menu-item-type'        => $type,
                'menu-item-xfn'         => Narrow::string($item['xfn'] ?? ''),
            ];

            $args += $this->resolveTarget($type, $item, $warnings);

            $children = $item['children'] ?? null;
            $children = is_array($children) ? $this->resolveItems(array_values($children), $warnings) : [];
            $resolved[] = ['args' => $args, 'children' => $children];
        }

        return $resolved;
    }

    /**
     * The `object`/`object-id`/`url` part of one item's args: a `custom` item keeps its URL,
     * a post_type/taxonomy item is re-resolved by slug on this environment.
     *
     * @param array<mixed> $item
     * @param array<int, string> $warnings
     * @return array{menu-item-object: string, menu-item-object-id: int, menu-item-url: string}
     */
    private function resolveTarget(string $type, array $item, array &$warnings): array
    {
        if ($type === 'custom') {
            $url = Narrow::string($item['url'] ?? '');
            if ($url === '') {
                throw new MenuException(esc_html('A "custom" menu item must include a non-empty "url".'));
            }

            foreach ($this->customUrlWarnings($url) as $warning) {
                $warnings[] = $warning;
            }

            return ['menu-item-object' => '', 'menu-item-object-id' => 0, 'menu-item-url' => $url];
        }

        $object     = Narrow::string($item['object'] ?? '');
        $objectSlug = Narrow::string($item['objectSlug'] ?? '');
        if ($object === '' || $objectSlug === '') {
            throw new MenuException(esc_html(
                "A \"{$type}\" menu item must include a non-empty \"object\" and \"objectSlug\".",
            ));
        }

        return [
            'menu-item-object'    => $object,
            'menu-item-object-id' => $this->resolveObjectId($type, $object, $objectSlug),
            'menu-item-url'       => '',
        ];
    }

    // The identity resolution this whole service exists for: never trust a raw
    // `_menu_item_object_id` from another environment, always re-look-up the target by its
    // stable slug on THIS environment (PostByPath).
    private function resolveObjectId(string $type, string $objectType, string $objectSlug): int
    {
        if ($type === 'taxonomy') {
            $term = get_term_by('slug', $objectSlug, $objectType);
            if (!$term instanceof \WP_Term) {
                throw new MenuTargetNotFoundException(esc_html(
                    "No \"{$objectType}\" term with slug \"{$objectSlug}\" was found on this environment. Menu items are resolved by " .
                    'identity, they cannot reference content that does not exist here.',
                ));
            }

            return (int) $term->term_id;
        }

        $post = $this->findTarget($objectSlug, $objectType);
        if ($post === null) {
            throw new MenuTargetNotFoundException(esc_html(
                "No \"{$objectType}\" post with slug \"{$objectSlug}\" was found on this environment. Menu items are resolved by " .
                'identity, they cannot reference content that does not exist here.',
            ));
        }

        return (int) $post->ID;
    }

    /** @return array<int, string> */
    private function customUrlWarnings(string $url): array
    {
        $target = wp_parse_url($url);
        $host   = $target['host'] ?? null;
        if ($host === null) {
            return []; // a relative path is always on this site
        }

        $currentHost = wp_parse_url(home_url())['host'] ?? null;
        if ($currentHost !== null && strcasecmp((string) $host, $currentHost) === 0) {
            return [];
        }

        return [
            "Custom menu item URL \"{$url}\" points to a different domain (\"{$host}\") than this environment " .
            "(\"{$currentHost}\"). Check that this is intentional before syncing it to another environment.",
        ];
    }

    /**
     * Writes `$resolved` top-down (a child's `menu-item-parent-id` is its parent's id on the site),
     * and only deletes the items no longer in the file once everything else is written:
     * `resolveItems()` already rules out a bad *input* tree before this runs, but
     * wp_update_nav_menu_item() can still fail mid-way for reasons outside that (a DB error, a
     * race). Every item changed so far is then put back and every created one deleted, so the menu
     * is left exactly as it was.
     *
     * @param array<int, array{args: array<string, mixed>, children: array<int, mixed>}> $resolved
     */
    private function writeItems(int $menuId, array $resolved): void
    {
        $existing = [];
        foreach ($this->replaceableItems($menuId) as $item) {
            $existing[$item->ID] = $item;
        }

        $wanted = [];
        $this->flatten($resolved, 0, $wanted);
        $matches = $this->matchItems($wanted, $menuId, $existing);

        $ids        = [0 => 0]; // key in $wanted => item id on the site
        $createdIds = [];
        $changed    = [];
        try {
            foreach ($wanted as $key => $item) {
                $args    = [...$item['args'], 'menu-item-parent-id' => $ids[$item['parent']]];
                $current = isset($matches[$key]) ? $existing[$matches[$key]] : null;
                if (!$current instanceof \WP_Post) {
                    $ids[$key]    = $this->writeItem($menuId, 0, $args);
                    $createdIds[] = $ids[$key];
                    continue;
                }

                $ids[$key] = $current->ID;
                if (!$this->isWritten($current, $args)) {
                    $meta      = $this->metaOf($current->ID);
                    $changed[] = [$current, $meta];
                    // The file has no "title attribute": left out, WordPress would empty it.
                    $this->writeItem($menuId, $current->ID, [...$args, 'menu-item-attr-title' => $current->post_excerpt]);
                    // A menu plugin saves its fields from the wp-admin form on this same write, and
                    // drops its data when the request has none.
                    $this->restoreMeta($current->ID, array_diff_key($meta, array_flip(self::ITEM_META)), self::ITEM_META);
                }
            }
        } catch (\Throwable $error) {
            $this->undoItems($changed, $createdIds);

            throw $error;
        }

        $removed = array_values(array_diff_key($existing, array_flip($matches)));
        $this->reattachKeptItems($menuId, $removed, array_values(array_diff_key($ids, [0 => 0])));

        foreach ($removed as $item) {
            $deleted = wp_delete_post($item->ID, true);
            if ($deleted === false || $deleted === null) {
                throw new MenuException(esc_html('Failed to delete the original menu item.'));
            }
        }
    }

    /**
     * The tree as one list, a parent always before its children, keyed from 1 (`parent` 0: top level).
     *
     * @param array<int, array{args: array<string, mixed>, children: array<int, mixed>}> $resolved
     * @param array<int, array{args: array<string, mixed>, parent: int}> $flat
     */
    private function flatten(array $resolved, int $parentKey, array &$flat): void
    {
        foreach ($resolved as $item) {
            $key        = count($flat) + 1;
            $flat[$key] = ['args' => $item['args'], 'parent' => $parentKey];
            // resolveItems() builds the children with this same shape, which a PHPDoc type can't
            // spell out recursively.
            /** @var array<int, array{args: array<string, mixed>, children: array<int, mixed>}> $children */
            $children = $item['children'];
            $this->flatten($children, $key, $flat);
        }
    }

    /**
     * @param array<int, array{args: array<string, mixed>, parent: int}> $wanted
     * @param array<int, \WP_Post> $existing by item id
     * @return array<int, int> key in $wanted => item id
     */
    private function matchItems(array $wanted, int $menuId, array $existing): array
    {
        $rawParentOf = [];
        $exported    = [];
        $ignored     = [];
        foreach ($this->itemsOf($menuId) as $item) {
            $rawParentOf[$item->ID] = $this->parentOf($item->ID);
            $exported[$item->ID]    = $this->exportItem($item, $ignored);
        }

        $parents = $this->exportedParents($rawParentOf, $exported);
        $onSite  = [];
        foreach ($exported as $itemId => $node) {
            if ($node !== null && isset($existing[$itemId])) {
                $onSite[$itemId] = [
                    'content' => implode("\0", $this->contentOf($existing[$itemId])),
                    'parent'  => $parents[$itemId],
                    'target'  => implode("\0", $this->targetOf($itemId)),
                ];
            }
        }

        return MenuItemMatcher::match(
            array_map(fn(array $item): array => [
                'content' => implode("\0", $this->wantedContent($item['args'])),
                'parent'  => $item['parent'],
                'target'  => implode("\0", $this->wantedTarget($item['args'])),
            ], $wanted),
            $onSite,
        );
    }

    /**
     * The fields of an item other than its target and its place, as wp_update_nav_menu_item() takes them.
     *
     * @return array<string, string>
     */
    private function contentOf(\WP_Post $item): array
    {
        return [
            'menu-item-classes'     => implode(' ', $this->exportClasses($item->ID)),
            'menu-item-description' => $this->descriptionOf($item),
            'menu-item-target'      => Narrow::string(get_post_meta($item->ID, '_menu_item_target', true)),
            'menu-item-title'       => (string) $item->post_title,
            'menu-item-xfn'         => Narrow::string(get_post_meta($item->ID, '_menu_item_xfn', true)),
        ];
    }

    /**
     * @param array<string, mixed> $args
     * @return array<string, string>
     */
    private function wantedContent(array $args): array
    {
        $content = [];
        foreach (['menu-item-classes', 'menu-item-description', 'menu-item-target', 'menu-item-title', 'menu-item-xfn'] as $key) {
            $content[$key] = Narrow::string($args[$key] ?? '');
        }

        return $content;
    }

    /**
     * @param array<string, mixed> $args
     * @return list<string> what targetOf() reads once the item is written
     */
    private function wantedTarget(array $args): array
    {
        $type = Narrow::string($args['menu-item-type'] ?? '');

        return $type === 'custom'
            ? [$type, sanitize_url(trim(Narrow::string($args['menu-item-url'] ?? '')))]
            : [$type, Narrow::string($args['menu-item-object'] ?? ''), (string) Narrow::int($args['menu-item-object-id'] ?? 0)];
    }

    // An item the push does not change is not written at all.
    /** @param array<string, mixed> $args */
    private function isWritten(\WP_Post $item, array $args): bool
    {
        return $item->menu_order === ($args['menu-item-position'] ?? null)
            && $this->parentOf($item->ID) === ($args['menu-item-parent-id'] ?? null)
            && $this->contentOf($item) === $this->wantedContent($args);
    }

    /**
     * @param int $itemId 0 to create the item
     * @param array<string, mixed> $args
     */
    private function writeItem(int $menuId, int $itemId, array $args): int
    {
        $verb    = $itemId === 0 ? 'create' : 'update';
        $written = wp_update_nav_menu_item($menuId, $itemId, wp_slash($args));
        if (is_wp_error($written)) {
            throw new MenuException(esc_html("Failed to {$verb} menu item: " . $written->get_error_message()));
        }

        if ($written === 0) {
            throw new MenuException(esc_html("Failed to {$verb} menu item: WordPress returned no item ID."));
        }

        return (int) $written;
    }

    // One item that can't be put back must not keep the others from it: the caller rethrows the
    // error that stopped the push, so a second one is only logged.
    /**
     * @param list<array{\WP_Post, array<array-key, list<string>>}> $changed
     * @param list<int> $createdIds
     */
    private function undoItems(array $changed, array $createdIds): void
    {
        $undo = [];
        foreach ($changed as [$item, $meta]) {
            $undo[$item->ID] = function () use ($item, $meta): void {
                $this->restoreItem($item, $meta);
            };
        }

        foreach ($createdIds as $createdId) {
            $undo[$createdId] = static function () use ($createdId): void {
                wp_delete_post($createdId, true);
            };
        }

        foreach ($undo as $itemId => $step) {
            try {
                $step();
            } catch (\Throwable $failure) {
                error_log("Loopress menus: failed to undo menu item {$itemId}: " . $failure->getMessage()); // phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_error_log -- the response carries the first error, this one is logged where the site owner looks
            }
        }
    }

    /** @param array<array-key, list<string>> $meta */
    private function restoreItem(\WP_Post $item, array $meta): void
    {
        wp_update_post(wp_slash([
            'ID'           => $item->ID,
            'menu_order'   => $item->menu_order,
            'post_content' => $item->post_content,
            'post_excerpt' => $item->post_excerpt,
            'post_parent'  => $item->post_parent,
            'post_title'   => $item->post_title,
        ]));
        $this->restoreMeta($item->ID, $meta);
    }

    // Not Narrow::map(): PHP turns a key like "123" into an integer, which it would drop.
    /** @return array<array-key, list<string>> every meta of an item, each key with its values as stored */
    private function metaOf(int $itemId): array
    {
        $meta = [];
        $all  = get_post_meta($itemId);
        foreach (is_array($all) ? $all : [] as $key => $values) {
            $meta[$key] = array_map(Narrow::string(...), (array) $values);
        }

        return $meta;
    }

    /**
     * Puts the meta of an item back to `$before`, writing only the keys that differ.
     *
     * @param array<array-key, list<string>> $before
     * @param list<string> $except keys left as they are now
     */
    private function restoreMeta(int $itemId, array $before, array $except = []): void
    {
        $now = array_diff_key($this->metaOf($itemId), array_flip($except));
        $failed = [];
        foreach (array_keys($before + $now) as $key) {
            if (($before[$key] ?? []) === ($now[$key] ?? [])) {
                continue;
            }

            delete_metadata('post', max(0, $itemId), wp_slash((string) $key));
            foreach ($before[$key] ?? [] as $value) {
                if (add_post_meta($itemId, wp_slash((string) $key), wp_slash(maybe_unserialize($value))) === false) {
                    $failed[$key] = $key;
                }
            }
        }

        if ($failed !== []) {
            throw new MenuException(esc_html(
                "Failed to restore the data of menu item {$itemId}: " . implode(', ', $failed),
            ));
        }
    }

    private function parentOf(int $itemId): int
    {
        return Narrow::int(get_post_meta($itemId, '_menu_item_menu_item_parent', true));
    }

    // An item the push leaves alone (see replaceableItems()) under a removed one goes to the item of
    // the file with the same target, or to the top level when there is none.
    /**
     * @param list<\WP_Post> $removed
     * @param list<int> $writtenIds every item of the file
     */
    private function reattachKeptItems(int $menuId, array $removed, array $writtenIds): void
    {
        $removedIds = array_column($removed, 'ID');
        foreach ($this->itemsOf($menuId) as $item) {
            $parentId = $this->parentOf($item->ID);
            if (in_array($item->ID, $removedIds, true) || in_array($item->ID, $writtenIds, true) || !in_array($parentId, $removedIds, true)) {
                continue;
            }

            $target  = $this->targetOf($parentId);
            $matches = array_filter($writtenIds, fn(int $id): bool => $this->targetOf($id) === $target);
            update_post_meta($item->ID, '_menu_item_menu_item_parent', (string) (array_values($matches)[0] ?? 0));
        }
    }

    /** @return list<string> what an item links to */
    private function targetOf(int $itemId): array
    {
        $meta = static fn(string $key): string => Narrow::string(get_post_meta($itemId, $key, true));
        $type = $meta('_menu_item_type');

        // A custom item's object id is its own id.
        return $type === 'custom' ? [$type, $meta('_menu_item_url')] : [$type, $meta('_menu_item_object'), $meta('_menu_item_object_id')];
    }

    // What a push updates or deletes: every item the export holds, and every one the site shows. An item left
    // out of the file because its target is gone, and hidden on the site, stays as it is: the target
    // can come back (a taxonomy whose plugin is inactive).
    /** @return list<\WP_Post> */
    private function replaceableItems(int $menuId): array
    {
        $shown    = wp_get_nav_menu_items($menuId);
        $shownIds = $shown === false ? [] : array_column($shown, 'ID');
        $ignored  = [];

        return array_values(array_filter(
            $this->itemsOf($menuId),
            fn(\WP_Post $item): bool => in_array($item->ID, $shownIds, true) || $this->exportItem($item, $ignored) !== null,
        ));
    }
}
