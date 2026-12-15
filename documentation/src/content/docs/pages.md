---
title: Static Pages
description: Version-control hand-written HTML pages and push them to WordPress.
edition: full
---

A static page is a plain `.html` file in your project's `pages/` directory. `lps page push` turns each file into a WordPress page (`post_type=page`) whose slug is the file name: `pages/legal-notice.html` becomes `/legal-notice/` on a site using pretty permalinks, or a `?page_id=` URL on Plain permalinks. Either way, use the URL `lps page list` reports rather than assuming the pretty form. The page is rendered inside your active theme, header and footer included, classic and block themes alike.

`pages/home.html` is the exception: it becomes the site's **front page**, served at `/`. Once its `status` is `publish`, pushing it sets **Settings > Reading** to "A static page" with this page as the homepage, replacing whatever the site showed there before (its latest posts, or another page), and the push says so. A `draft` `home.html` is pushed like any other page but never becomes the front page, so visitors never land on an unpublished home. Switching it back to `draft` while it's the front page reverts the site to showing its latest posts.

The file is the only source of truth. A page pushed by Loopress can no longer be edited in wp-admin, so what's in Git is always what's on the site.

Not sure a static page is the right resource? See [Which one to use](/which-one/). Templates, parts and theme CSS now live on the [Themes](/themes/) page.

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
| `hide-title` | `false` | `true` or `false`. Hides the theme's own page title block, useful when your HTML already has its own heading. Same block-theme-only scope as `full-width`. |
| `template` | Theme default | A template slug the active theme offers for pages: one it ships (a block theme's `templates/<slug>.html`, or a classic theme's `page-<slug>.php`), or one of your own [templates](/themes/#templates-and-parts). WordPress refuses an unknown slug, and the push of that page fails with a 422 listing the templates the active theme offers. When the template lives in the inactive Loopress child theme, the message points to `activateChildTheme` in `loopress.json` or `lps theme child activate`. |

Any other key, or any other status, is rejected before anything is sent to WordPress, so a typo never silently falls back to a default.

File names must be lowercase letters and digits separated by single hyphens (`legal-notice.html`, not `-legal--notice.html`): WordPress would rewrite such a slug and the page would no longer match its file. Only `.html` files are allowed in `pages/` (dotfiles such as `.DS_Store` are ignored), and subdirectories are not supported yet: one file per page, at the top of the directory. A file that breaks any of these rules stops the whole push before any network call.

The directory is `pages/` by default, set `pageDir` in [`loopress.json`](/loopress-json/#resource-directories) to change it.

## Behavior

When several pages are pushed, each one is pushed on its own: a refused page doesn't stop the others, and the command fails at the end with the number of pages that failed.

### What gets refused

The push is refused, and nothing is written for that page, when:

- a page with the same slug already exists on WordPress but wasn't created by Loopress, unless you [take it over](#taking-over-an-existing-page).
- the Loopress page is in the trash. Restore it manually in wp-admin before pushing it again.
- the slug is already used by another page, a media file, or is reserved by WordPress. WordPress would otherwise rename your page to `about-2` behind your back. Rename your file.
- the HTML is over 512 KB, or all managed pages together are over 8 MB. Both limits can be raised with the `loopress_max_file_bytes` and `loopress_max_files_total_bytes` filters (the second argument is `'pages'`).

### How it renders, and known limits

The HTML is stored in a hidden post meta, never in the page's regular content (`post_content`, which stays empty). It is inserted through the `the_content` filter, before shortcodes and embeds run, so shortcodes, oEmbed links and image lazy-loading work as on any page. Automatic paragraphs (`wpautop`) are turned off for these pages only, your markup is output as written.

- **Shortcodes from other plugins may lose their styles.** Many plugins decide whether to load their CSS and JS by looking for their shortcode in `post_content`. Since it's empty, the shortcode renders but without its assets on those plugins. Plugins that load their assets from the shortcode itself are not affected.
- **Bare pages need a block theme.** A page is rendered inside its template. For a page without the theme's header and footer, push a [template](/themes/#templates-and-parts) that leaves them out. Classic themes have no such option.
- **WordPress search matches a page's title, not its HTML.** Core search includes `post_title`, so a page can turn up by title, but it never matches inside the pushed HTML, since that lives outside `post_content`.
- **Deactivating Loopress** leaves these pages empty between the theme's header and footer. Nothing leaks, and `lps doctor` reports the missing plugin.
- **Pushed HTML is not filtered.** Like [REST routes](/routes/) and [hooks](/hooks/), anything you push, `<script>` included, runs on the site as is. Pushing requires an administrator (`manage_options`) account.
- There is no `lps page pull` or `lps page rm` yet: to remove a page, trash it in wp-admin and delete its file.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--json`, and `--yes` where it applies. Pages have no `pull`: the files in Git are the source of truth. Pages are also part of [`lps push`, `lps diff`, and `lps dev`](/workflow/) (a saved file is pushed to your local environment right away).

| Command | What it does |
|---------|--------------|
| `lps page push [SLUG]` | Push every page, or only `SLUG`. Supports `--dry-run` and `--overwrite`. |
| `lps page list` | List the pages managed by Loopress on WordPress, with their status and URL. |
| `lps page diff` | What differs (HTML, title, status and the other header fields) between `pages/` and WordPress. Also part of the aggregate [`lps diff`](/workflow/#lps-diff) (`--only page`). |
| `lps page rollback` | Put back the pages the last push changed, see below. |

### `lps page push`

```bash
lps page push
lps page push legal-notice
lps page push about --overwrite
```

### Taking over an existing page

When a page with the same slug already exists on WordPress but wasn't created by Loopress (you're rebuilding your current `/about/` page as a file), the push lists those pages and asks once whether to take them over. Without a terminal to ask in (CI, the MCP server), they count as failed unless you pass `--overwrite`.

Taking over keeps the page's URL and ID, so its menu items, internal links and SEO plugin data keep working, which deleting it in wp-admin and pushing a new one would break. From then on the page shows your file and is locked in wp-admin like any Loopress page. Its original content is saved as a WordPress revision first, unless your site disables revisions. `--dry-run` doesn't detect these pages, only the real push does.

### `lps page rollback`

Put back the pages the last `lps page push` changed, as they were before it: HTML, title, status and header. A page that push created is not removed, the command lists it. See [Rollback](/rollback/) for `--list`, `--to` and `--dry-run`.

## In wp-admin

In **Pages**, a page pushed by Loopress carries a **Managed by Loopress** badge and has no Edit or Quick Edit link: the editor, Quick Edit and bulk edit are closed for it, including its slug, status and template, all of which come from the pushed file instead. You can still:

- add it to a menu;
- move it to the trash. The next push then refuses it until you restore it;
- preview a `draft` page: the **Preview** row action opens the real rendered page, the same read-only check WordPress's own front-end draft preview uses.

Because the editor is closed, the SEO plugin's meta box and the featured image are not reachable for these pages either.

## Related

<<<<<<< Updated upstream
- [Which one to use](/which-one/)
- [Block Patterns](/block-patterns/), to include a block of markup in a page
- [Themes](/themes/), for your templates, template parts and theme CSS
=======
The HTML is stored in a hidden post meta, never in the page's regular content (`post_content`, which stays empty). It is inserted through the `the_content` filter, before shortcodes and embeds run, so shortcodes, oEmbed links and image lazy-loading work as on any page. Automatic paragraphs (`wpautop`) are turned off for these pages only, your markup is output as written.

- **Shortcodes from other plugins may lose their styles.** Many plugins decide whether to load their CSS and JS by looking for their shortcode in `post_content`. Since it's empty, the shortcode renders but without its assets on those plugins. Plugins that load their assets from the shortcode itself are not affected.
- **Bare pages need a block theme.** A page is rendered inside its template. For a page without the theme's header and footer, push a [template](#templates-and-parts) that leaves them out. Classic themes have no such option.
- **WordPress search matches a page's title, not its HTML.** Core search includes `post_title`, so a page can turn up by title, but it never matches inside the pushed HTML, since that lives outside `post_content`.
- **Deactivating Loopress** leaves these pages empty between the theme's header and footer. Nothing leaks, and `lps doctor` reports the missing plugin.
- **Pushed HTML is not filtered.** Like [REST routes](/routes/) and [hooks](/hooks/), anything you push, `<script>` included, runs on the site as is. Pushing requires an administrator (`manage_options`) account.
- There is no `lps page pull` or `lps page rm` yet: to remove a page, trash it in wp-admin and delete its file.
>>>>>>> Stashed changes
