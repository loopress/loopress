---
title: Menus
description: Push, pull and list WordPress nav menus and the active theme's menu locations from the command line.
edition: light
---

The `menu` command group lets you version-control WordPress nav menus (Appearance > Menus) as plain JSON files in Git, one file per menu, plus the active theme's menu locations.

A menu item's `post_type`/`taxonomy` target is never pushed by its raw WordPress id, ids are not the same on two environments. Instead each item is resolved by identity: a post type or taxonomy slug (`object`) plus the target's own slug (`objectSlug`). For a child page, `objectSlug` is its full path (`account/profile`), since several pages can share the slug `profile` under different parents. A bare slug still resolves when exactly one page has it, and fails with the list of matching paths when several do. `menu push` re-resolves that identity on the target environment every time; if the target doesn't exist there, the push fails clearly instead of guessing or silently dropping the item.

Menu locations (which menu is assigned to "Primary Navigation", "Footer", etc.) are a per-theme setting in WordPress, not a site-wide one. `menu pull`/`menu push` read and write them for whichever theme is active at the time.

## Quick example

```bash
# 1. Pull menus and locations from WordPress
lps menu pull

# 2. Edit locally, commit to Git
git add menus/ && git commit -m "feat: add a footer menu"

# 3. Push to WordPress
lps menu push
```

## File format

```
menus/
  main.json
  footer.json
  menu-locations.json
```

Each menu file holds `{ "slug", "name", "items" }`. Any other key is refused: the file counts as a failed push (a misspelled `items` must never empty a menu). The one exception is `warnings`, which older pulls wrote: it is accepted and ignored. `items` is a tree (children nested under their parent, not a flat list with parent ids) for a readable git diff:

```json
{
  "slug": "main",
  "name": "Main Menu",
  "items": [
    {
      "type": "post_type",
      "object": "page",
      "objectSlug": "about",
      "title": "",
      "url": null,
      "classes": [],
      "target": "",
      "xfn": "",
      "description": "",
      "children": [
        {
          "type": "custom",
          "object": null,
          "objectSlug": null,
          "title": "External docs",
          "url": "https://docs.example.com",
          "classes": [],
          "target": "_blank",
          "xfn": "",
          "description": "",
          "children": []
        }
      ]
    }
  ]
}
```

`lps menu push` prints a warning for a dangling item whose target was deleted, an item type Loopress doesn't push (only `post_type`, `taxonomy`, and `custom` are supported), or an off-environment `custom` URL. These warnings are never written to the file.

`menu-locations.json` holds `{ "<location>": "<menu slug>" | null }` for every location the active theme registers:

```json
{
  "primary": "main",
  "footer": "footer",
  "social": null
}
```

:::note
Out of scope: legacy menu widgets, multisite, and guessing at an orphaned item whose target slug no longer exists anywhere, that's reported as an explicit error (push) or warning (pull), never a fuzzy match. An item whose page or post is in the trash stays in the file, with a warning: WordPress hides it until you restore the target, and the items under it keep their place.
:::

## Behavior

- **Pull mirrors the site.** Local menu files no longer present on WordPress are removed on pull. See [pull mirrors the site](/concepts/#pull-mirrors-the-site). `menu-locations.json` is a single file, so it is always overwritten in place. A theme that registers no locations gets no file, and `lps diff` reads a missing file like `{}`: locations are additive. On push, a location the active theme does not register (for example after a theme switch) is skipped with a warning and stays in the file; when none of the file's locations is registered, the push says the file was skipped, and `lps diff` compares only the locations the active theme registers. A location assigned to a menu that does not exist on the site is refused with an error naming the menu.
- **A menu is one atomic unit, matched by its `slug`.** A menu file needs `items` (an intentionally empty menu is `"items": []`) and refuses any top-level key other than `slug`, `name`, `items` and `$schema`, so a typo like `itmes` fails the push (a dry run too, and `lps validate`) instead of emptying the menu. If one item fails halfway, the items of the menu are put back as they were.
- **An item that is still in the file keeps its id**, and with it the data other plugins attached to it (an icon, a mega menu). The file holds no id, so an item is recognized by what it links to, then by its own fields (title, classes, ...) and its place: a renamed or moved item is found again. When two items link to the same page and nothing tells which is which, for example one was renamed and the other removed, neither is guessed: both are deleted and the one in the file is created again, without that data. The same goes for an item whose link changed.
- **The `slug` must be one WordPress keeps as is.** WordPress would store `Up-Case` as `up-case`, and the next pull would write a second file: `lps validate` and `lps menu push` refuse it and name the slug to write.
- **A menu name is kept as typed.** A file pulled with an older Loopress Full can hold `&amp;` for an `&` in the name, and shows as changed. Run `lps menu pull` to refresh it.
- **Items are resolved by identity, not by id**: a `post_type` or `taxonomy` target by its slug, so the same file works on every environment.
- **Off-site `custom` links warn, they don't fail.** A `custom` item whose absolute URL points at another domain than the target environment is a nudge to double check.
- **A menu edited while the push runs is not overwritten.** Right before writing each menu, the push compares it with the menu it read when it started (the one saved for rollback), and WordPress refuses the write if the menu changes between that read and the write. A menu edited in **Appearance > Menus** meanwhile fails with "changed while this push ran", the other menus are written. `--overwrite` skips the comparison.
- **Every push saves a snapshot**, so `lps menu rollback` puts it back, see [Rollback and Snapshots](/rollback/). If a push prints a snapshot warning, no snapshot was saved and it cannot be rolled back, so check for one before relying on rollback.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--json`, and `--yes` where it applies.

| Command | What it does |
|---------|--------------|
| `lps menu pull [path]` | Download every nav menu and the active theme's menu locations from WordPress and write them as `.json` files. |
| `lps menu push [path]` | Upload local `.json` files to WordPress. |
| `lps menu list` | Print every nav menu and the active theme's menu locations currently on WordPress. |
| `lps menu diff [path]` | Show what differs between your local menus and menu locations and a WordPress environment, or between two environments with `--against`. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only menu`). Exits `0` in sync, `1` on drift, `2` when the comparison failed. |
| `lps menu rollback` | Restore menus and menu locations on WordPress to the snapshot saved automatically before an earlier `lps menu push`. See [Rollback and Snapshots](/rollback/). `--list` shows the snapshots, `--to <id>` picks an older one. |

### `lps menu pull`

Download every nav menu and the active theme's menu locations from WordPress and write them as `.json` files.

```bash
lps menu pull [path]
```

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./menus` (or `loopress.json`'s `menuDir`) | Local directory where menus are written |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be written without touching the filesystem |

Local menu files no longer present on WordPress are removed on pull, so the directory always mirrors the site. See [pull mirrors the site](/concepts/#pull-mirrors-the-site) for the confirmation asked first. `menu-locations.json` is a single file, not a list, so it's always overwritten in place.

**Example:**

```bash
lps menu pull --dry-run
```

### `lps menu push`

Upload local `.json` files to WordPress.

```bash
lps menu push [path]
```

Each menu is matched by its own `slug`, which is its permanent identity, like ACF's `key`. Its items are updated in place, created or deleted to match the file, see [Behavior](#behavior) for how an item is recognized. A menu is pushed as one atomic unit. Every `post_type`/`taxonomy` item is re-resolved by `object`/`objectSlug` on the target environment first; if any item can't be resolved there, the whole push for that menu fails before anything is written, rather than partially writing it.

A `custom` item whose URL is absolute and points at a different domain than the target environment produces a warning, not a failure, menus can legitimately link off-site. It's a nudge to double check before syncing the same menu to another environment.

| Argument | Default | Description |
|----------|---------|-------------|
| `path` | `./menus` (or `loopress.json`'s `menuDir`) | Local directory to read `.json` files from |

| Flag | Description |
|------|-------------|
| `--dry-run` / `-d` | Show what would be pushed without making any changes |

**Example:**

```bash
lps menu push ./menus
```

### `lps menu list`

Print every nav menu and the active theme's menu locations currently on WordPress.

```bash
lps menu list
```

| Flag | Description |
|------|-------------|
| `--json` | Output raw JSON instead of formatted text |

**Example output:**

```
main (Main Menu): 4 item(s)
footer (Footer Menu): 2 item(s)

locations:
  primary: main
  footer: footer
  social: (unassigned)
```

## Related

- [Which one to use](/which-one/)
- [Rollback and Snapshots](/rollback/)
