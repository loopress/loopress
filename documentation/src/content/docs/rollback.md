---
title: Rollback and Snapshots
description: Undo a push or an rm. Every real push and every rm saves a snapshot of what it replaced or deleted, and rollback restores it.
---

Every real `push` (not a `--dry-run`) saves a snapshot of the environment's state right before it writes anything, and completes it with the state it left once it ends. `rollback` restores that state. A push that changed nothing on the site (every item already up to date) saves none, so `rollback` with no `--to` still goes back to before the last push that changed something.

A snapshot is not a backup: it holds what one push replaced, never your posts, orders or uploads. Keep your backups.

A rollback undoes a push or an `rm`. Every `rm` (`cpt`, `taxonomy`, `meta`, `role`, `pattern`, `route`, `hook`, `block`, `snippet`, `option`, `app`, `page`) reads the state before deleting and saves a snapshot of the objects it deletes, then prints ``Undo with `lps <resource> rollback`.`` That includes an object with no file in your repo, such as a snippet created in wp-admin, which a deletion would otherwise lose for good. A `--dry-run` saves nothing. Rolling back such a snapshot puts the deleted objects back and nothing else. An app comes back only when its files fit in the snapshot (the size limit of a push). A page removed with `lps page rm` goes to the WordPress trash, and its rollback takes it out of the trash.

An `rm` refuses when it cannot read the site's state first ("no snapshot can be saved and nothing was removed"), so nothing is deleted without an undo. If the object is removed but saving the snapshot afterwards fails, the `rm` only warns, and `rollback` cannot bring that object back. Production confirmation is asked as for a push, see [Safety](/safety/).

```bash
lps snippet rollback            # undo the most recent snippet push
lps snippet rollback --list     # list the available snapshots
lps snippet rollback --to 1732000000000
lps snippet rollback --dry-run  # show what would be restored
```

## A push that fails partway

A push is not atomic: when one item fails, the items written before it stay on the site, and nothing is rolled back for you. The push still saves its snapshot, then warns with what it wrote, what failed and the restore point, before its usual `N failed to push` error:

```text
This push stopped partway and was not rolled back. Written: book, failed: event. Restore point: snapshot 1732000000000, undo with `lps cpt rollback --env staging --to 1732000000000`.
```

"No restore point was saved by this push." means the site did not change (nothing was written) or the snapshot could not be saved. With `--json`, the error output also carries `partialPush`: `{"written": [...], "failed": [...], "restorePoint": "<snapshot id>" | null}`. A file that cannot be read is left out of the push and ends it with its own error, without this report: every other item was written. So does an item the push refuses before writing it (a form the site would strip, an id that may come from another site, a page Loopress did not create): it is named as failed, the others are written. This covers ACF, blocks, custom post types, forms, menus, options, pages, patterns, post meta, roles, snippets, taxonomies and Global Styles.

## A push or a rollback that is cut

The snapshot is on your machine before the first write, so a push killed halfway (Ctrl+C, a closed terminal, a lost machine connection), or one whose site stopped answering, can still be undone:

```bash
lps option rollback         # shows what differs from before that push, then asks
lps option rollback --yes   # no prompt, needed outside a terminal
```

The rollback says that the push did not finish. It cannot know what the push had time to write, so it shows everything that differs from before it, among the items the push was writing, and puts those back. The other items are left as they are. A value that is neither the one before the push nor the one it was writing may be an edit made on the site since: the rollback names it, and overwrites it only after a prompt or with `--overwrite`. Plugins, theme versions and Composer always need that when something changed, because what a Composer run was about to install is not known. `--list` marks such a snapshot with "push did not finish".

You can also just push again: what the cut push wrote is not taken for a change made outside Loopress. For snippets, check first that the cut push did not create one: a snippet created right before the cut is created again.

A rollback that is cut is finished by running the same command again. To undo it instead, the message gives the `--to <id>` to use.

If the snapshot cannot be saved (a full disk, a read-only checkout), the push stops before it writes anything. `--overwrite` pushes without one, with a warning. A push that changed nothing (refused, or nothing to push) leaves no snapshot.

This first snapshot is only on your machine, the site receives the completed one: a push cut in a CI job can only be undone from that job's own files.

## Which resources support it

Every resource that has a `push` has a `rollback`: see the `rollback` column of [What each command covers](/workflow/#what-each-command-covers). The command is always `lps <resource> rollback`, with the exact name in that table.

Plugins, theme versions and Composer go through the site's Composer: the rollback runs it again with the earlier versions, so a package the push installed is uninstalled and one it uninstalled is reinstalled. Plugins and theme versions go back to the exact versions of the snapshot. Composer puts back the earlier `composer.json`, constraints included, and resolves it again: a package can land on another version than the snapshot's `composer.lock`, the rollback lists those. A rollback that downgrades a package warns, `--dry-run` included, and needs `--force`: a downgrade replaces files only, it does not undo the database migrations the newer version ran.

## Flags

| Flag | Description |
|------|-------------|
| `--list` | List the available snapshots (id, timestamp, environment) instead of rolling back |
| `--to <id>` | Restore this snapshot instead of the most recent one |
| `--clear` | Delete the snapshots of this resource, on your machine and on the site, instead of rolling back |
| `--dry-run` / `-d` | Show what would be restored without changing anything |
| `--overwrite` | Roll back even over changes made on the site outside Loopress since that push |
| `--yes` / `-y` | Skip the prompts: the list of what the rollback deletes (and, on a production environment in CI, its confirmation). It does not override the outside change check |
| `--force` | Plugins, theme versions and Composer: roll back even when it downgrades a package |
| `--env <name>` | Roll back this environment instead of the default one |

## Where snapshots live

Once the push ends, the CLI keeps the snapshot twice:

- **On your machine**, in `.loopress/snapshots/<resource>/<environment>/` at the root of your project. It is a cache: the `.loopress/` directory ignores itself in Git, so snapshots are never committed.
- **On the site**, in a table of the Loopress plugin (admin capability only). Each row carries the site's URL, so a site cloned by your host never uses the rows of the original. The last 10 per resource are kept, and a snapshot above 1 MiB is not stored there (the CLI warns, the local copy stays).

`rollback` and `rollback --list` read your machine first and fall back to the site when it has none. So you can roll back from a CI job, from a teammate's laptop, from a fresh checkout, or after a push made through the MCP server (which runs from a temporary copy of the project):

```bash
lps option rollback --list --env production   # the snapshots kept on the site
lps option rollback --env production --yes
```

The same fallback feeds the check for [changes made outside Loopress](/concepts/#changes-made-outside-loopress): a push from CI compares the site with the state the latest push left, whoever made it, and refuses to overwrite an outside change (`--overwrite` to force it). When the site holds no snapshot for the resource yet, a CI push falls back to the site's push log (`GET loopress/v1/pushes`), at resource level: it refuses to overwrite a resource (ACF, menus, post types, taxonomies, post meta, roles, forms) that changed since its last push, when the push would change at least one of its objects. A site that Loopress never pushed to has nothing to overwrite and passes. When the plugin is too old to report changes, or the push log cannot be read, the push refuses (`--dry-run` only warns): update Loopress Full, or pass `--overwrite`. The CLI keeps its local snapshots.

An option snapshot holds the values the push replaced, an API key included. They already sit in the same database, but a rotated key stays in the last snapshots: empty them with `lps <resource> rollback --clear`, which deletes the snapshots of that resource on your machine and on the site. Options listed in `exclude` in `loopress.json` are never snapshotted. App builds keep their snapshot on your machine only (a build is larger than a site snapshot may be).

## How a rollback is applied

1. **Outside change check.** The CLI reads the environment and compares it with the state right after the push that saved the snapshot. If something changed since (an edit in wp-admin, another push), other than to the values the rollback puts back, it shows the difference and asks before overwriting it. Without a terminal, or in CI, it refuses: pass `--overwrite` to roll back anyway.
2. **Targeted restore.** Only the objects that differ from the snapshot are written back, the rest is left alone.
3. **Code is mirrored, configuration is not.** A rollback does exactly what its push did. The push of code mirrors the project, so its rollback also deletes what the push added: a hook file or a REST route file the push created is deleted (`lps hook rollback`, `lps route rollback`), a template or part the push added leaves the child theme (`lps theme child rollback`), a package the push added is uninstalled (plugins, theme versions and Composer: a plugin or theme installed by hand since is left alone). `lps app rollback` commits each app's previous build whole, so a file the push added leaves the build (it stays on disk one more generation, the grace every deploy keeps), and an app the push created is removed (an app created since by someone else is left alone). The configuration pushes (ACF, menus, options, custom post types, taxonomies, post meta, roles, forms, patterns, pages, Global Styles and snippets) only create and update, so their rollbacks do too: an object created after the snapshot is **not** removed, because deleting a field group or a post type could hide content entered since. The CLI warns about what stays, delete it yourself if needed. `--json` leaves what stays out of `restored.removed`, except a plugin installed by hand since: `plugin rollback --overwrite` may list it although it is kept and warned about.
4. **Deletions are listed and confirmed.** Before deleting anything, the rollback lists the objects it will delete. In a terminal it asks, `--yes` skips the prompt, and without a terminal it refuses without `--yes`. `--dry-run` only lists them. On an environment of type `production`, the [production guard](/ci/#production-needs-a-ci-provider) applies as for a push.

Your local files are not changed by a rollback. Run the resource's `pull` afterwards to bring them back in line with the site. Pages, templates and parts have no `pull`: check out the files of the snapshot's push in Git instead (`lps diff --only page`, `--only template`, `--only part` shows what still differs).

## From an AI agent

Each rollback is also an [MCP tool](/cli/mcp/#tools) (`snippet_rollback`, `acf_rollback`, ...), behind the same two-step confirmation as every mutating tool. The tool takes `overwrite` to roll back over changes made outside Loopress, which it otherwise refuses. Like every mutating tool, it refuses an environment of type `production`, including when it is the default environment, and the confirmed call rolls back the environment that was previewed. See [Confirming changes](/cli/mcp/#confirming-changes).

## Related

- [Safety](/safety/): what stops or asks before a change goes through
- [Undo a Bad WordPress Deploy: lps diff and Rollback](/cookbook/site-as-code/undo-bad-deploy-lps-diff-rollback-wordpress/)
