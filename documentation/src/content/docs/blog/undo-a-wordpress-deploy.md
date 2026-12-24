---
title: Undo a Bad WordPress Deploy Without Restoring a Backup
description: A backup restore also erases the orders and comments since. Loopress snapshots each resource before every push, so you undo only the change that broke the site.
date: 2026-12-14
draft: false
cliVersion: 0.39.0
wordpressPluginVersion: 2026.23.0
authors:
  - maxime
tags:
  - rollback
  - deployment
  - workflow
  - wordpress
excerpt: When a deploy breaks a WordPress site, the usual undo button is a full backup restore, which also erases every order, comment, and form entry since. Loopress keeps a snapshot of what each push replaced, so undoing a deploy touches only what the deploy touched.
---

You push a change to a hook, the checkout page starts throwing errors, and you need the previous version back. Now.

On most WordPress sites the undo button is the host's backup restore. It works, and it rolls back everything: the hook, but also every order placed, comment posted, and form submitted since the backup was taken. To undo a five-line change, you erase an hour of real business.

## What "undo" should mean

A deploy changes a known set of things. Undoing it should put those things back and leave everything else alone. That needs two pieces of information: what the push replaced, and what it left behind.

Every `lps <resource> push` records both. Right before writing anything, it saves a snapshot of the environment's current state for that resource (the "before"), along with what the push is about to write (the "after"). Then it pushes. An `lps <resource> rm` saves one too, so a deletion is undone the same way.

```bash
lps hook push --env production
# ...checkout breaks...
lps hook rollback --env production
```

`rollback` restores the most recent snapshot. It shows you what it's about to change first, one line per item, with a patch for each modified one. On an environment of type `production`, both commands ask for a confirmation at the terminal first, and an AI agent going through the MCP server cannot roll back production at all.

## Pick an older snapshot

```bash
lps hook rollback --list
```

```text
Snapshots for "hook" on "production" (most recent first):
  1759312800000  2026-10-01T10:00:00.000Z
  1759226400000  2026-09-30T10:00:00.000Z
```

```bash
lps hook rollback --to 1759226400000 --dry-run
```

`--dry-run` prints the restore plan and stops. The last 10 snapshots are kept per resource and per environment.

## The part that makes it safe: drift detection

A rollback is only harmless if nobody touched the site since the push. Say your deploy also pushed an ACF field group, and ten minutes later a client fixed a typo in one of its labels through wp-admin. Blindly restoring the pre-deploy state would silently erase their fix.

So before restoring, `rollback` compares the environment's current state with the "after" half of the snapshot, what your push expected to leave behind. If they differ, something else changed the site in between, and you get that diff first:

```text
ACF has changed on https://example.com since that push:
  ~ field-groups/group_event_details
```

(An ACF object is identified by its type and its ACF key, followed by a patch of what changed.)

In a terminal, you're asked whether to overwrite those later changes, and the default answer is no. In a script or CI, the command refuses outright unless you pass `--overwrite`. You decide with the evidence in front of you, instead of finding out from the editor on Monday.

The same idea protects the push itself: a push that would overwrite something edited on the site since the latest push, whoever made it, from a laptop or from CI, stops and names it, unless you pass `--overwrite`. More on that in [WordPress config drift: see it, keep it or undo it](/blog/wordpress-config-drift-detection/).

## What it covers

Every resource that has a `push` has a `rollback`: ACF objects, REST routes, hooks, forms, menus, tracked options, theme styles, pages, apps, and the rest. Each has its own command (`lps acf rollback`, `lps hook rollback`, and so on), because each push takes its own snapshot. The aggregate `lps push` goes through the same per-resource pushes, so a full deploy leaves one snapshot per resource it touched.

Plugins, theme versions and Composer dependencies go through the site's Composer: their rollback runs it again with the earlier versions. A rollback that downgrades a package needs `--force`, for the reason any downgrade does: it replaces files, it doesn't undo the database migrations the newer version ran.

## Two limits worth knowing before you rely on it

**Configuration rollbacks create and update, they never delete.** If your bad push *added* a new field group, rolling back restores everything that push changed, but the new field group stays. The command tells you so, naming each item present now but absent from the snapshot, so you can remove it by hand. This is deliberate: an ACF push never deletes, so a rollback, which is a push of the old state, doesn't either, and deleting a field group could hide content entered since. Code is the exception, because its push mirrors the project: the rollback also removes what the push added, a hook or REST route file, a child theme template, a plugin, theme or Composer package it installed, an app it created. It lists those deletions and asks before making them.

**Snapshots live outside Git.** A snapshot holds the environment's full state for that resource, values the push replaced included, so it is never committed. The CLI keeps it twice: in `.loopress/` on the machine that pushed, and in a table of the plugin on the site, the last 10 per resource. A push from a CI runner saves its snapshot on the site too, so a deploy made in CI can be rolled back from your laptop with the same `rollback` command. The exceptions stay on the machine that pushed: a snapshot above 1 MiB, and app builds.

## Where this fits

Backups are still your disaster recovery. A broken server, a corrupted database, a compromised site: restore the backup. Rollback is for the far more common case, a deploy that did exactly what you asked and it turned out to be the wrong thing. That case deserves an undo that is as narrow as the change.

---

```bash
npm install -g @loopress/cli
```

Rollback works for every resource your edition of the plugin syncs. The [Rollback reference](/rollback/) covers every flag and the exact behavior of each resource, and [Deploy and rollback](https://loopress.dev/features/deploy-and-rollback) shows the whole path from staging to production.
