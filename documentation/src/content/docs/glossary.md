---
title: Glossary
description: The words the Loopress docs, CLI and plugin use, one term per idea.
---

One term per idea, the same in the CLI, the plugin and these docs. When the CLI has a word for it, the docs use that word.

| Term | Means | Not |
|------|-------|-----|
| **resource** | A kind of thing Loopress manages: ACF, options, hooks, [pages](/pages/), REST routes. One `lps <resource>` command group each. | "feature", which stays for [Light and Full](/wordpress-plugin/#feature-comparison) and for a piece of work you [hold back](/concepts/#holding-a-feature-back-from-an-environment) |
| **environment** | A named entry of `loopress.json`, the one `--env` picks. Its type, URL and credentials live in the machine's `config.json` (see `lps project config`), not in `loopress.json`, which only holds exclusions. | "site" |
| **site** | The WordPress install an environment points to. | "environment" |
| **page** | The `page` resource: a hand-written `.html` file pushed as a WordPress page. | "static page", which WordPress uses for any page or the static front page |
| **pins** | The `plugins` and `themes` keys of `loopress.json`: the versions Loopress installs. | "lockfile", which is only `composer.lock` |
| **REST route** | A custom route registered by a file in `routes/`, managed with `lps route`. | "API route", "endpoint", "Custom API Route" |
| **push** | Write the repo's state to a site, with `lps push` or `lps <resource> push`. | "deploy", "sync", "upload" |
| **pull** | Write a site's state to the repo's files. It never commits. | "sync", "import", "download", "fetch" |
| **deployment** | What an `lps push` records in the cloud: the site's URL, the status, the command, the commit and the steps. Sent only with an account token, for a linked environment. | "deploy" as a noun |
| **drift** | Any difference between the repo and a site: work you have not pushed yet, or a change made on the site. `lps diff` exits `1` on a difference in the resources it compares; plugin and theme versions are checked with `lps plugin status` and `lps theme status`. Before a push, your own unpushed work is drift too, and normal. | A synonym for an outside change |
| **change outside Loopress** (outside change) | One change made on the site outside Loopress (wp-admin, WP-CLI, another plugin). The bad case of drift: the next push would overwrite it. See [Changes made outside Loopress](/concepts/#changes-made-outside-loopress). | "outside edit", "wp-admin edit", "drift check" (say "outside change check") |
| **prune** | The part of a push that removes from the site what the repo no longer has. | "mirror" (a pull that removes local files whose object is gone) |
| **mirror** | A pull that makes the local directory match the site, removing local files whose object is gone. | "prune" |
| **snapshot** | The copy of what a push replaced: the CLI reads the prior state before it writes, then saves the snapshot after the push (a failed save only warns), and a [rollback](/rollback/) restores it. | "backup" |
| **Loopress Light**, **Loopress Full** | The two editions of the WordPress plugin. | "Lite", "Pro" |
| **Global Styles** | The Site Editor's **Styles** settings, pulled and pushed with `lps theme style`. | "theme styles" |
| **CPT** | Write "custom post type" in prose, `cpt` only in `lps cpt` and the `cpt/` directory. | |
| **Application Password** | The WordPress credential each environment holds, created in the user's profile. | "app password" |
| **app** | A single-page app built to `dist/` and mounted by a shortcode, see [Apps](/apps/). | "application" |
| **wp-admin** | The WordPress admin screens. | "dashboard", "backend" |

Back to [Concepts](/concepts/).
