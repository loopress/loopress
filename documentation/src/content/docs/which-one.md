---
title: Which one to use
description: "Snippet, hook, REST route, dynamic block, static page or single-page app: what triggers each one, what it can return, and which to pick."
edition: full
---

Six resources ship PHP, HTML or JavaScript to a site, and they overlap. What tells them apart is **what triggers the code** and **what it produces**.

## Decision table

| I need... | Use | What triggers it | What it can return | Edition |
|---|---|---|---|---|
| A URL that answers with data (a webhook, a JSON feed, a PDF) | a [REST route](/routes/) | An HTTP request to `/wp-json/loopress-api/v1/<slug>` | JSON, or a raw response such as a file | Full |
| To react to a WordPress event, or run a job on a schedule | a [hook](/hooks/) | A WordPress action, filter or cron schedule | Nothing for an action or a cron job, the filtered value for a filter. No URL. | Full |
| PHP, CSS, JS or HTML run by a snippet plugin (WPCode or Code Snippets), or code you already keep there | a [snippet](/snippets/) | The snippet plugin's own location: everywhere, front end, admin, header, footer or a shortcode | What the snippet type prints | Full |
| HTML built from the database on every request, with its own CSS and JS, placed in a page or a template | a [dynamic block](/dynamic-blocks/) | The block being rendered in a page, template or Query Loop | HTML from `render.php` | Full |
| A page whose HTML is written by hand, at its own URL | a [static page](/pages/) | A visit to the page's URL | The HTML file, inside the theme | Full |
| An interactive React, Vue or Svelte front end | a [single-page app](/apps/) | The `[loopress_app name="..."]` shortcode in a page | A built JavaScript bundle mounted in the page | Full |

For fixed markup reused on several pages, with nothing to compute, a [block pattern](/block-patterns/) is simpler than any of the above.

## Hesitating between two

- **Hook or snippet.** Both run PHP on WordPress events. A hook is a class with `#[Action]`, `#[Filter]` and `#[Cron]` attributes, pushed from `hooks/`. A snippet is a file that a snippet plugin runs, with a location and a shortcode option of its own. Pick a hook for new code, a snippet when the code must stay in WPCode or Code Snippets.
- **REST route or hook.** A route has a URL and a permission check (administrators only until you open it). A hook has neither: it runs whenever the event it is bound to fires.
- **Dynamic block or shortcode in a snippet.** A block loads its CSS and JS only where it renders, takes typed attributes and works inside a Query Loop. See [Dynamic Blocks](/dynamic-blocks/).
- **Static page or single-page app.** A static page is HTML with no JavaScript framework. An app is a build output mounted by a shortcode into a page you manage in wp-admin.
- **REST route or app.** An app is the front end, a route is the data behind it: an app reads its route through the `restUrl` and `restNonce` the shortcode exposes.

Every resource here runs code or HTML on your site as is, so each one needs the Full edition of the plugin. See [Safe by Default](/safety/) for what the plugin does when one of them is wrong.
