---
title: Pages
description: WordPress pages in Git, as HTML files in pages/ pushed with lps page. A page managed by Loopress can no longer be edited in wp-admin.
edition: full
---

A page is a plain `.html` file in your project's `pages/` directory. The `page` command group manages them: `lps page push` turns each file into a WordPress page (`post_type=page`) whose slug is the file name: `pages/legal-notice.html` becomes `/legal-notice/` on a site using pretty permalinks, or a `?page_id=` URL on Plain permalinks. Either way, use the URL `lps page list` reports rather than assuming the pretty form. The page is rendered inside your active theme, header and footer included, classic and block themes alike.

`pages/home.html` is the exception: it becomes the site's **front page**, served at `/`. Once its `status` is `publish`, pushing it sets **Settings > Reading** to "A static page" with this page as the homepage, replacing whatever the site showed there before (its latest posts, or another page), and the push says so. A `draft` `home.html` is pushed like any other page but never becomes the front page, so visitors never land on an unpublished home. Switching it back to `draft` while it's the front page reverts the site to showing its latest posts.

The file is the only source of truth. A page pushed by Loopress can no longer be edited in wp-admin, so what's in Git is always what's on the site.

Not sure a page is the right resource? See [Which one to use](/which-one/). For templates, parts and theme CSS, see [Themes](/themes/).

## Quick example

```html
<!-- pages/legal-notice.html -->
<!--
title: Legal notice
status: publish
-->
<section class="legal">
  <h1>Legal notice</h1>
  <p>...</p>
</section>
```

```bash
git add pages/ && git commit -m "feat: legal notice page"
lps page push
```

The page is live at `/legal-notice/` on a site using pretty permalinks. `lps page list` prints the URL to use.

## File format

The file may start with an HTML comment of `key: value` lines. It stays valid HTML, so you can open the file in a browser to preview it. The header is removed from what gets pushed.

| Key | Default | Description |
|-----|---------|-------------|
| `title` | Derived from the slug (`legal-notice` → `Legal notice`) | The page title, used by the theme and in `<title>`. |
| `status` | `draft` | `draft` or `publish`. Declarative: switching a published page back to `draft` unpublishes it on the next push. |
| `full-width` | `false` | `true` or `false`. On a block theme, drops the theme's max-width and side padding for this page's content only, including the padding of the template's own wrappers around it (header and footer keep theirs). Horizontal only: the space the template leaves above and below the content stays, use your own [page template](/themes/#templates-and-parts) to remove it. Silent no-op on a classic (non-block) theme. |
| `hide-title` | `false` | `true` or `false`. Hides the theme's own page title block, useful when your HTML already has its own heading. Same block-theme-only scope as `full-width`: on a classic theme it has no effect, and the push does not say so. |
| `template` | Theme default | A template slug the active theme offers for pages: one it ships (a block theme's `templates/<slug>.html`, or a classic theme's PHP file with a `Template Name:` header, named with its `.php`), or one of your own [templates](/themes/#templates-and-parts). WordPress refuses an unknown slug, and the push of that page fails with a 422 listing the templates the active theme offers. When the template lives in the inactive Loopress child theme, the message points to `activateChildTheme` in `loopress.json` or `lps theme activate`. |

Any other key, or any other status, is rejected before anything is sent to WordPress, so a typo never silently falls back to a default.

File names must be lowercase letters and digits separated by single hyphens (`legal-notice.html`, not `-legal--notice.html`): WordPress would rewrite such a slug and the page would no longer match its file. Only `.html` files are allowed in `pages/` (dotfiles such as `.DS_Store` are ignored), and subdirectories are not supported yet: one file per page, at the top of the directory. A file that breaks any of these rules stops the whole push before any network call.

The directory is `pages/` by default, set `pageDir` in [`loopress.json`](/loopress-json/#resource-directories) to change it.

## Behavior

When several pages are pushed, each one is pushed on its own: a refused page doesn't stop the others, and the command fails at the end with the number of pages that failed.

### What gets refused

The push is refused, and nothing is written for that page, when:

- a page with the same slug already exists on WordPress but wasn't created by Loopress, unless you [take it over](#taking-over-an-existing-page).
- the page was edited on the site while the push ran, unless you pass `--overwrite`. Look at the change with `lps page diff`, then push again.
- the page Loopress manages is in the trash, `--overwrite` included. Restore it manually in wp-admin before pushing it again.
- the slug is already used by another page, a media file, or is reserved by WordPress. WordPress would otherwise rename your page to `about-2` behind your back. Rename your file.
- the HTML is over 512 KB, or all managed pages together are over 8 MB. Both limits can be raised with the `loopress_max_file_bytes` and `loopress_max_files_total_bytes` filters (the second argument is `'pages'`).

### How it renders, and known limits

The HTML is stored in a hidden post meta, never in the page's regular content (`post_content`, which stays empty). When something else writes a `post_content` on the page (another plugin, WP-CLI), `lps page diff` shows it as `content`, and the push, which would blank it, stops unless you pass `--overwrite`. It is inserted through the `the_content` filter, before shortcodes and embeds run, so shortcodes, oEmbed links and image lazy-loading work as on any page. Automatic paragraphs (`wpautop`) are turned off for these pages only, your markup is output as written.

- **Shortcodes from other plugins may lose their styles.** Many plugins decide whether to load their CSS and JS by looking for their shortcode in `post_content`. Since it's empty, the shortcode renders but without its assets on those plugins. Plugins that load their assets from the shortcode itself are not affected.
- **Bare pages need a block theme.** A page is rendered inside its template. For a page without the theme's header and footer, push a [template](/themes/#templates-and-parts) that leaves them out. On a classic theme, you can only pick a page template the theme already ships, with `template`.
- **WordPress search matches a page's title, not its HTML.** Core search includes `post_title`, so a page can turn up by title, but it never matches inside the pushed HTML, since that lives outside `post_content`.
- **Deactivating Loopress** leaves these pages empty between the theme's header and footer. Nothing leaks, and `lps doctor` reports the missing plugin.
- **Pushed HTML is not filtered.** Like [REST routes](/routes/) and [hooks](/hooks/), anything you push, `<script>` included, runs on the site as is. Pushing requires an administrator (`manage_options`) account.
- There is no `lps page pull` yet. To remove a page, use `lps page rm`.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--dry-run`, `--json` and `--yes`, each where it applies. Pages have no `pull`: the files in Git are the source of truth. Pages are also part of [`lps push`, `lps diff`, and `lps dev`](/workflow/) (a saved file is pushed to your local environment right away).

| Command | What it does |
|---------|--------------|
| `lps page push [SLUG]` | Push every page, or only `SLUG`. Supports `--dry-run` and `--overwrite`. |
| `lps page list` | List the pages managed by Loopress on WordPress, with their status and URL. |
| `lps page diff` | What differs (HTML, title, status and the other header fields) between `pages/` and WordPress. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only page`). |
| `lps page rm SLUG` | Move a page to the WordPress trash and delete its file, see below. Supports `--dry-run` and `--yes`. |
| `lps page rollback` | Put back the pages the last push or `rm` changed, see below. |

### `lps page push`

```bash
lps page push
lps page push legal-notice
lps page push about --overwrite
```

### Taking over an existing page

When a page with the same slug already exists on WordPress but wasn't created by Loopress (you're rebuilding your current `/about/` page as a file), the push lists those pages and asks once whether to take them over. Without a terminal to ask in (CI, the MCP server), they count as failed unless you pass `--overwrite`.

Taking over keeps the page's URL and ID, so its menu items, internal links and SEO plugin data keep working, which deleting it in wp-admin and pushing a new one would break. From then on the page shows your file and is locked in wp-admin like any page Loopress manages. Its original content is saved as a WordPress revision first, unless your site disables revisions.

Before it writes anything, the push names each page and what changes besides its content, and `--dry-run` does too:

```
take over contact (published, will become draft)
```

A file without a `status` is a draft, so taking over a published page with it puts the page offline: add `status: publish` to keep it online.

`lps page rollback` undoes a takeover: the page gets its status, title, content and template back, is no longer managed by Loopress, and can be edited in wp-admin again. A page edited on the site between the moment the push read it and the moment it writes it is not taken over, even with `--overwrite`, because the rollback could not give that edit back: push again.

Taking over needs a Loopress plugin that can give the page back. On an older one the push refuses it, with `--overwrite` too, and asks you to update the plugin.

### `lps page rm`

```bash
lps page rm legal-notice
```

Shows the page's title, status and URL, asks for confirmation (always on a production environment, `--yes` skips the prompt), saves a snapshot, moves the page to the WordPress trash and deletes `pages/legal-notice.html`. The page is trashed, never permanently deleted, so its ID, menu items and SEO data come back if you undo it. The file is deleted only once the site has trashed the page. It warns, without refusing, when the front page, the posts page or a menu item points at the page. A page Loopress does not manage is refused.

Undo it with `lps page rollback`: the page is taken out of the trash and rewritten from the snapshot. The file is not recreated, check it out of Git.

### `lps page rollback`

Put back the pages the last `lps page push` or `lps page rm` changed, as they were before it: HTML, title, status and header. A page that push took over is [given back](#taking-over-an-existing-page) as it was. A page that push created is not removed, the command lists it. See [Rollback](/rollback/) for `--list`, `--to` and `--dry-run`.

## In wp-admin

In **Pages**, a page pushed by Loopress carries a **Managed by Loopress** badge and has no Edit or Quick Edit link: the editor, Quick Edit and bulk edit are closed for it, including its slug, status and template, all of which come from the pushed file instead. You can still:

- add it to a menu;
- move it to the trash. The next push then refuses it until you restore it (`lps page rm` trashes it for you, and `lps page rollback` restores it);
- preview a `draft` page: the **Preview** row action opens the real rendered page, the same read-only check WordPress's own front-end draft preview uses.

Because the editor is closed, the SEO plugin's meta box and the featured image are not reachable for these pages either.

## Related

- [Which one to use](/which-one/)
- [Block Patterns](/block-patterns/), to include a block of markup in a page
- [Themes](/themes/), for your templates, template parts and theme CSS
