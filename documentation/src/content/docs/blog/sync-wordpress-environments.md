---
title: Syncing WordPress Configuration Between Environments Without a Database Dump
description: Moving a menu or a plugin setting from staging to production shouldn't mean overwriting production's database. Loopress copies configuration between environments as files, and leaves the content alone.
date: 2026-12-03
draft: true
cliVersion: 0.26.0
wordpressPluginVersion: 2026.11.0
authors:
  - maxime
tags:
  - environments
  - workflow
  - staging
  - wordpress
excerpt: The standard answer for syncing WordPress between environments is "sync the database". That's a nuclear option for what should be a surgical change. Here's how to move configuration from staging to production and nothing else.
---

You spent the afternoon on staging: a new ACF field group for case studies, a reworked footer menu, an updated SEO title template, two new snippets. Now all of it has to reach production.

The standard answer is to sync the database. Every staging tool and every host's "push to live" button does some version of it, and it overwrites production's content with staging's: every order, comment, and form entry since the last sync, gone. For a handful of settings, that's a nuclear option.

The alternative is to redo everything by hand on production, and hope you click the same things in the same order.

## Configuration isn't content

The reason database syncs are so blunt is that WordPress keeps two very different things in the same tables. **Content** is what the site's users and editors produce: posts, orders, comments, form entries. It's born on production and belongs there. **Configuration** is what you build: field groups, menus, snippets, SEO templates, plugin settings, routes. It's born on staging (or your laptop) and needs to travel.

A database sync can't tell them apart. Loopress only ever handles the second kind, as files.

## First, see the difference

Before moving anything, ask what's actually different:

```bash
lps diff --env staging --against production
```

Both environments are read live and compared resource by resource: snippets, ACF objects, API routes, hooks, forms, options, menus, static pages, theme styles, Composer dependencies. You get the list of what exists on one side and not the other, and a patch for everything that changed. If there's something on production you *don't* recognize, now is the time to find out, not after overwriting it.

## Then pull, review, commit, push

```bash
lps pull --env staging && git add -A && git diff --staged \
  && git commit -m "Sync staging: case studies, footer menu" \
  && lps push --env production
```

`lps pull` brings staging's state into your working tree, `git diff` shows exactly what changed, and the commit is what you review. `lps push --env production` then sends that commit, not whatever staging holds at that moment. Production asks for confirmation (`--yes` in CI), and `--dry-run` previews the push first.

Two behaviours make it safe to use without thinking too hard:

- **A failed pull stops the chain.** The `&&` keeps the commit and the push from running, but a pull that fails on one resource can still have updated the others in your working tree. Run `git status`, then keep what you want or `git restore .` and `git clean -fd` to discard it before retrying.
- **Every push is snapshotted.** Each resource push saves what it replaced, so `lps acf rollback --env production` (or `menu`, `option`, `snippet`...) undoes that resource if the push was a mistake.

## What it carries, and what it doesn't

The aggregate `lps pull` and `lps push` handle WordPress.org plugins (pinned in `loopress.json`), Composer dependencies, ACF, API routes, hooks, forms, menus, tracked options, snippets, and Global Styles once the project tracks them. A few things behave differently, and they're worth knowing before your first sync:

- **Your local files are overwritten with staging's state.** That's how the pull works. Commit or stash your work first, then look at `git diff` after the pull: it's a precise record of what is about to move to production.
- **Static pages come from your files, not from staging.** Pages have no `pull` (the file is the source of truth), so the push sends whatever is in your `pages/` directory.
- **Theme styles are opt-in.** They travel only once the project has a Global Styles file (run `lps theme style pull --env staging` once to start), and are skipped with a note on a classic-theme site instead of breaking the sync.
- **Menus need their targets.** A menu item pointing at a page that doesn't exist on production fails that menu rather than guessing. Create the page first.
- **Ids don't travel.** A tracked option whose value embeds a post or user id means something else on production. Mark it `readonly` or leave it out.

## Surgical, when you need it

The aggregate commands go through every resource and report each failure, but they are not transactional: if a push fails halfway, the resources already pushed stay on the site (undo them with their `rollback`), and a failed pull leaves the successful ones in your working tree. When only one thing should move, every resource has its own pull and push:

```bash
lps menu pull --env staging
git diff menus/                       # just the footer change? good
lps menu push --env production --yes
```

Same result as a sync button, restricted to exactly the change you reviewed, with a commit to show for it.

## The workflow this enables

Staging becomes where configuration is built and tested, production is where content lives, and Git is how configuration moves from one to the other:

```bash
lps diff --env staging --against production   # what's about to move
lps pull --env staging \
  && git add -A && git status                 # bring it down, see what changed
git diff --staged                             # review it, stop here if it is wrong
git commit -m "Sync staging: case studies, footer menu" \
  && lps push --env production                # move it
```

No dump, no search-replace on URLs, no content lost. And the next time someone asks what changed on production last Tuesday, the answer is a commit.

---

```bash
npm install -g @loopress/cli
```

ACF, menus, options, and theme styles work with Loopress Light. Everything else the aggregate commands carry needs [Loopress Full](/wordpress-plugin/).
