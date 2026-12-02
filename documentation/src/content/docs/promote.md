---
title: Promote an Environment
description: Copy every tracked resource from one environment to another with lps promote, and skip what the target site can't hold.
---

How to copy the state of one environment to another, for example a setup built by hand on staging. To ship what was reviewed, deploy the same commit to each environment instead, see [staging then production](/ci/github-actions/).

## Promote one environment to another

Copy every tracked resource that has a pull from one environment to another: `lps pull` from the source, then `lps push` to the target. Templates, template parts, Theme CSS and static pages have no pull, so for them `lps push` sends your local files to the target.

```bash
lps promote staging production
lps promote production staging --dry-run
lps promote staging production --skip-unsupported
```

`--skip-unsupported` is passed to the pull and to the push, see [skipping what a site can't hold](#skipping-what-a-site-cant-hold). Each site is judged on its own: a resource the source skipped keeps your local files, and the push still sends them if the target can hold it.

`promote` pulls the source first, so it pushes the source's live state (for the resources that have a pull), not a commit. It fits copying a state built on staging by hand, not CI, where you want to ship what was reviewed: for that, deploy the same commit to each environment, see [staging then production from the same commit](/ci/github-actions/#staging-then-production-from-the-same-commit).

A real promotion **overwrites your local tracked files** with the source environment's, so it always asks for confirmation (`--yes` in CI), whatever the target's name. If the pull fails, nothing is pushed. Changes made on the target outside Loopress stop the push the same way they stop `lps push`: pass `--overwrite` to promote anyway. To undo a promotion, run the [`rollback`](/rollback/) of each resource that has one, with `--env` set to the target.

With `--dry-run`, the source is pulled into a throwaway copy of the project and the push is only previewed from there: the preview shows what a real promotion would push, and your own files stay untouched. It refuses to run when `loopress.json` points a directory outside the project, use `lps diff --env <from> --against <to>` instead.

The push honors the target's [excludes](/concepts/#holding-a-feature-back-from-an-environment): a feature held back from it is not promoted, and what the target already has under an excluded path stays.

## Skipping what a site can't hold

By default, a project that uses something the site can't hold (ACF inactive, no form or snippet plugin, a Full feature on Loopress Light) is refused: `lps push` pushes nothing, `lps pull` fails that resource. That is deliberate, since pushing the rest can leave a site that looks fine and is broken.

For a quick setup of a site that lacks some of it, pass `--skip-unsupported` to `lps push`, `lps pull`, `lps diff` or `lps promote` (which hands it to its pull and its push). Each such resource is reported as skipped with its reason (`ACF is not active, skipped (--skip-unsupported)`), skipping a resource does not set a failure exit code by itself, and a final warning lists every skipped resource with how to fix it. With `--json`, the entry has `status: "skipped"` and a `reason`. Nothing else changes: without the flag the behavior is the one above.

The commands of a single resource (`lps hook push`, `lps acf list`, `lps block pull`, ...) read the site the same way: on a site that can't hold the resource, they stop before any request with `Not supported by <environment>: <reason>. <fix>.`, instead of a raw 404. They have no `--skip-unsupported`, since there is nothing else to run.

The skipped resources may be needed by the others: a page that places a dynamic block, or code that calls a hook, won't work on the site until that resource is pushed. For a lasting, per-environment choice, hold the feature back with [`exclude`](/concepts/#holding-a-feature-back-from-an-environment) instead.

## Related

- [Global commands](/workflow/), for `lps push`, `lps pull` and `lps diff`
- [Rollback](/rollback/)
