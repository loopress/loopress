---
title: Themes
description: Theme versions in loopress.json, plus Global Styles, templates, parts and CSS as files, pushed with lps theme. Styles and templates need a block theme.
edition: full
---

The `theme` command group puts everything about your theme in Git: the **versions** of the WordPress.org themes the site runs, the **Global Styles** you set in the Site Editor, and the **templates, template parts and CSS** of a Loopress child theme. Versions and templates need the Full edition of the plugin. Global Styles also work on Loopress Light. Global Styles, templates, parts and CSS need a [block theme](https://wordpress.org/documentation/article/block-themes/) as the active theme.

Not sure a theme file is the right place for your code? See [Which one to use](/which-one/).

## Quick example

```bash
# Versions: pin the installed themes in loopress.json
lps theme version pull

# Global Styles: pull the active theme's customizations
lps theme style pull

# Templates and parts: edit theme/templates/*.html, then write the child theme
lps theme child push

# Or push all three in order
lps theme push
```

## Versions

Themes are tracked as pins in `loopress.json` and installed on the site through Composer + [WPackagist](https://wpackagist.org/), the same way as [plugins](/plugins/). Only exact-version pins reproduce identically across environments; a `"latest"` entry is re-resolved on each push.

```json
{
  "themes": {
    "generatepress": "3.4.0"
  }
}
```

**The pins manage installed theme versions only. It never switches the active theme** (that can break a live site hard). Switching is an explicit [`lps theme activate`](#lps-theme-activate).

Themes live in `loopress.json`, even when your repo has a `composer.json`: that file holds PHP libraries only, and a `wpackagist-theme/*` entry in it is refused with the line to paste in `loopress.json`. `lps theme version pull` always writes `loopress.json`, and `lps theme version push` leaves the libraries to [`lps composer push`](/composer/cli/).

## Global Styles

Global Styles are the colors, typography and spacing you customize in the Site Editor's **Styles** screen. WordPress stores them in a `wp_global_styles` post, one per theme, separate from the theme's own `theme.json` (which lives in the theme's repository and is not what this manages). Only the active theme's Global Styles are pulled and pushed: switching the active theme and pulling again writes a new file, it never deletes the previous one. `lps theme style pull` and `lps theme style push` fail with a clear error when the active theme is a classic theme, one with a `theme.json` included. `lps theme pull`, `lps theme push` and `lps diff` skip Global Styles with a note instead, as does `lps theme push` when no file is tracked for the active theme.

```
theme/
  twentytwentyfour-global-styles.json
  templates/   # block templates, see Templates and parts
  parts/       # template parts
```

Each file is named `<stylesheet-slug>-global-styles.json` and holds `{ "settings", "styles" }`, the same shape as the `settings`/`styles` keys of a theme's `theme.json`. WordPress bookkeeping fields (the post id, `_links`) are never part of the tracked file. A pull keeps the parts that did not change as your file wrote them, `var:preset|...` references included. The file is written again as JSON, so an entry written on one line is spread over several. The directory is `./theme`, or `themeStyleDir` in [`loopress.json`](/loopress-json/#resource-directories). Multiple named style variations (WordPress 6.6+) are not supported yet, only the single active style set is managed.

## Templates and parts

On a block theme, your project can also version the theme's templates and template parts, as `.html` files of block markup (what the Site Editor saves): `theme/templates/<slug>.html` and `theme/parts/<slug>.html`, next to the [Global Styles](#global-styles) file.

`lps theme child push` writes them as the files of a **child theme** of your block theme, named after it with a `-loopress` suffix: `twentytwentyfive-loopress`, "Twenty Twenty-Five Loopress". That's the way WordPress expects a site to override a theme: the parent theme stays untouched and keeps receiving its updates, and everything the child doesn't override still comes from the parent.

```
theme/templates/single.html        → twentytwentyfive-loopress/templates/single.html
theme/templates/bare-landing.html  → twentytwentyfive-loopress/templates/bare-landing.html
theme/parts/header.html            → twentytwentyfive-loopress/parts/header.html
```

- **Any template of the [template hierarchy](https://developer.wordpress.org/themes/templates/template-hierarchy/)**: `single`, `single-post`, `archive`, `category-news`, `taxonomy-download_tag`, `page-no-title`... WordPress resolves the name. Override a parent template by using its name, or add your own.
- **Your own page templates**: a template with a header becomes a custom template a page can pick with its `template` header:

  ```html
  <!-- theme/templates/bare-landing.html -->
  <!--
  title: Bare landing
  postTypes: page
  -->
  <!-- wp:group {"tagName":"main"} -->
  <main class="wp-block-group"><!-- wp:post-content /--></main>
  <!-- /wp:group -->
  ```

  ```html
  <!-- pages/launch.html -->
  <!--
  status: publish
  template: bare-landing
  -->
  <section class="hero">...</section>
  ```

  This one has no header or footer part, so `launch` renders as a bare page.
- **Header keys.** Templates: `title` (the name in the template picker) and `postTypes` (comma-separated, `page` by default). Parts: `title` (derived from the slug) and `area` (`header` for `header` or `header-*`, `footer` for `footer` or `footer-*`, `uncategorized` otherwise). Loopress turns them into the child's `theme.json` (`customTemplates`, `templateParts`), keeping the parent's own entries. A file that opens on a block (`<!-- wp:... -->`) has no header.
- **No `theme` attribute on a template part.** `<!-- wp:template-part {"slug":"header","theme":"twentytwentyfive"} /-->` makes WordPress load the parent's header and ignore yours, so the push refuses it. Write `{"slug":"header"}`.
- **The child mirrors the project.** A push that changes anything rewrites it whole: a file you delete locally is removed from the child, and the parent's version comes back. The push lists those removals before it writes (`Removing what the project no longer has: templates/old, ...`), and `lps theme child rollback` brings them back. When every template, part and stylesheet already matches the site, the push writes nothing (`Child theme ... already up to date.`).
- **A file changed on the server stops the push.** The plugin records a hash of every file it writes to the child theme. When a file was added (a `functions.php` uploaded over FTP), edited or deleted there since the last push, from any machine, `lps theme child push` stops before writing and names each one. In a terminal it asks instead, and `--dry-run` only warns. An edit your files already hold does not stop it. Bring what you want to keep into the project, or pass `--overwrite`: the push then saves the added and edited files in its snapshot, and `lps theme child rollback` puts them back. When one cannot be saved (a link, an unreadable file, one over the `loopress_max_file_bytes` limit), the push refuses even with `--overwrite`. With a plugin too old to record hashes, the push and `lps theme child diff` warn that they cannot check. The first push after updating the plugin has no hashes to compare with yet: it still stops on a file Loopress cannot have written, and names the changed files it cannot tell about.
- **The child is activated only when you ask.** WordPress stores some settings per theme (menu locations, logo, widgets, Global Styles), so the push never switches themes on its own. Run [`lps theme activate`](#behavior) once, or set `"activateChildTheme": true` in [`loopress.json`](/loopress-json/#plugins-and-themes) so every `lps theme child push` (and so `lps push`) activates it when it isn't. A child without settings of its own starts from a copy of its parent's theme mods and Global Styles. Until it's active, the push warns that nothing changed on the site.
- **Edits made in the Site Editor** are saved by WordPress in the database, and that copy wins over the child's file. They're never overwritten: `lps theme child diff` and `lps diff` report them as outside changes (`siteEditor: "customized"`), and `lps theme child push` warns about them. Use **Clear customizations** in **Appearance > Editor** to go back to the pushed file.
- **Shortcodes don't see the posts of a Query Loop.** WordPress runs every shortcode of a template once, on the whole file, before it renders any block. A `[price]` inside a `wp:post-template` is replaced before the loop exists, so it shows the value of the page's own post for every item. For a value per item, use a [block binding](https://developer.wordpress.org/block-editor/reference-guides/block-api/block-bindings/) (WordPress 6.5+) registered in a [hook](/hooks/), with `uses_context` so it receives each item's `postId`:

  ```php
  register_block_bindings_source('my/price', [
      'label'              => 'Price',
      'uses_context'       => ['postId'],
      'get_value_callback' => fn(array $args, WP_Block $block) => my_price($block->context['postId']),
  ]);
  ```

  ```html
  <!-- wp:paragraph {"metadata":{"bindings":{"content":{"source":"my/price"}}}} --><p></p><!-- /wp:paragraph -->
  ```

  Dynamic blocks that read the current post when they render work in a loop as they are.
- Requires a block theme as the active theme (or the Loopress child itself). Another child theme can't be extended, WordPress has no grandchild themes.

File names are lowercase letters, digits, `_` and `-`, the characters of a post type or taxonomy slug (`taxonomy-download_tag.html`). Same directory rules as pages otherwise. The directories are `theme/templates/` and `theme/parts/` by default, set `templateDir` and `partDir` in [`loopress.json`](/loopress-json/#resource-directories) to change them. `lps push` pushes templates and parts before pages, so a new page can use a template pushed in the same run.

## Theme CSS

The same push bundles your theme's CSS into the child theme, with [esbuild](https://esbuild.github.io/), and the plugin loads it with WordPress's own functions, `style.css` after the parent theme's CSS, so your rule wins over the parent's when both have the same specificity. Two folders, two ways of loading:

```
theme/css/style.css             → twentytwentyfive-loopress/style.css, on every page
theme/blocks/core/button.css    → twentytwentyfive-loopress/blocks/core/button.css, only where a button renders
```

- **`theme/css/style.css` is the entry.** It `@import`s the other files of `theme/css/` in the order you want, which is the cascade order. Split it the way you like, one file per component works well (BEM, for example):

  ```css
  /* theme/css/style.css */
  @import "./reset.css";
  @import "./layout.css";
  @import "./c-card.css";
  ```

  CSS files without a `style.css` to import them are refused, nothing would load them.
- **`theme/blocks/<namespace>/<block>.css` styles one block**, named like the block: `core/button.css`, `core/navigation.css`, `woocommerce/product-price.css`. WordPress only prints it on a page that renders that block ([`wp_enqueue_block_style()`](https://developer.wordpress.org/reference/functions/wp_enqueue_block_style/)). A block style variation such as `is-style-outline` goes in its block's file. The push warns about a file named after no block registered on the site: a typo, or a block from a plugin that isn't active there.
- **Bundled.** `@import` is resolved, a relative `url()` to a font or an image is copied to the child's `assets/` and rewritten, and the result is minified. Absolute URLs are left alone. Sass and vendor prefixes aren't part of it: native CSS nesting and custom properties cover most of what they did.
- **Loaded on the site and in the editor**, once the child is the active theme. In both, `theme/css/style.css` comes after the parent theme's stylesheets. The files of `theme/blocks/` print where WordPress prints block CSS, which can be before them: to override a rule of the parent from a block file, give yours a higher specificity, or move it to `theme/css/`. A small stylesheet is inlined in the page instead of costing a request. Every push changes its version, so browsers never keep a stale copy.
- **Classes without a block of their own go in `theme/css/`.** A `.c-card` typed in the **Additional CSS class** field of a Group has nothing for WordPress to load it on. Same for blocks on nearly every page (`core/group`, `core/paragraph`): their file loads everywhere anyway.
- **Content loaded later can miss its block CSS.** A block rendered by a shortcode gets its CSS at the end of the page, so it can show unstyled for a moment. Content loaded with JavaScript (AJAX, REST) never gets it. Move that CSS to `theme/css/`.
- **Colors, fonts and spacing belong in [Global Styles](#global-styles)** first: WordPress turns them into CSS variables you can use here.

The directories are `theme/css/` and `theme/blocks/` by default, set `cssDir` and `blockCssDir` in [`loopress.json`](/loopress-json/#resource-directories) to change them.

## Behavior

- **Pull and push cover what can be pulled.** `lps theme pull` pulls versions, then Global Styles, and has no template pull: the files in Git are the source of truth. `lps theme push` pushes versions, then templates and parts, then Global Styles. It accepts `--force` (passed to the versions step) and `--overwrite` (passed to every step).
- **A push of Global Styles needs a file.** It fails clearly when no local file exists for the active theme: run `lps theme style pull` first.
- **`--force` allows downgrades** and lets Loopress take over a theme installed by hand. The same limits as [plugins](/plugins/#limits) apply: WordPress.org themes only, no rollback of database migrations, no multisite.
- **The aggregate commands skip what a site can't hold.** [`lps push`](/workflow/#what-each-command-covers) includes templates, parts and CSS and, once the project tracks them, Global Styles. `lps pull` includes Global Styles too. When the active theme is a classic theme, both skip Global Styles with a one-line note. Templates, parts and CSS are different: a classic theme cannot hold them, so `lps push` refuses before writing anything when the project has some. `lps diff` reports them as something the site cannot hold. Pass `--skip-unsupported` to push or compare everything else. Theme versions stay out of both: run `lps theme push` / `lps theme pull` explicitly.
- **Every real push saves a snapshot**, see [Rollback and Snapshots](/rollback/). `lps theme version rollback` sets Composer back to it: a theme the push installed is uninstalled, one it uninstalled is reinstalled, a re-pinned one goes back to its earlier version. It never switches the active theme, and refuses to uninstall it. A downgrade needs `--force`, with the same warning as [plugins](/plugins/#commands).
- **`lps theme child rollback` mirrors the push.** It puts back the child theme the last `lps theme child push` replaced: a template or part that push removed comes back, one it added is removed. The site only knows a hash of each CSS file, so the snapshot keeps the CSS bundle each push sent. The CSS before a push is restored when it is the bundle of the previous push from the same machine, or when the site had no CSS. Otherwise (the first CSS push from this machine, CSS pushed from somewhere else since), the rollback keeps the CSS that push sent, and says so. A file changed on the server that the push replaced with `--overwrite` comes back as it was, and the next push stops on it again. Activating the child theme (`activateChildTheme`) is not undone.
- **`lps theme child rollback` works while the child theme breaks the site.** A PHP fatal error in the child theme's `functions.php` answers 500 on every URL, the REST API included. When the site answers 500, the rollback asks the plugin to run its own requests without loading the child theme, and says so. It needs a version of the Loopress plugin that has this recovery on the site: an older one ignores the request, so the rollback fails on the 500. Update the plugin before the site breaks. A `functions.php` added on the server is an outside change: in a terminal the rollback asks you to confirm before removing it, and a non-interactive run needs `--overwrite`. Every other command still stops on the 500: without the child theme, they would miss the menu locations and post types it registers. It cannot help when the error is in the parent theme or in a plugin.
- **A child theme rollback can be refused.** After a theme switch, the rollback fails with "This snapshot is of \<saved>, the child theme of the active theme is now \<stylesheet>: activate its parent again to roll it back": activate the parent theme, then run the rollback again. A snapshot with no copy of the theme CSS (the push sent no CSS, and the site had none to restore from) fails with "This snapshot holds no copy of the theme CSS: restoring it would remove the CSS from the site". Pick an earlier snapshot with `--list` and `--to <id>`.
- **A Global Styles file refuses unknown top-level keys.** Only `settings` and `styles` (plus `version` and `$schema`) are allowed, so a typo like `stlyes` fails `lps theme style push` and `lps validate` before any write, instead of pushing empty styles.
- **Global Styles need an admin-capable account on WordPress 5.9+.** `lps theme style push` and `pull` fail with "Could not resolve the editable Global Styles post for "\<stylesheet>". Requires an admin-capable account (edit_theme_options) on WordPress 5.9+." when the application password belongs to a user without `edit_theme_options`, or the site runs an older WordPress. Use an administrator's application password.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--dry-run`, `--json` and `--yes`, each where it applies. Theme templates and pages are also part of [`lps push`, `lps diff`, and `lps dev`](/workflow/).

| Command | What it does |
|---------|--------------|
| `lps theme pull` / `lps theme push` | Everything theme related, in the order above. |
| `lps theme add <slug>` | Add a theme to `loopress.json`, pinned to `"latest"` unless you pass `--version`. Local file only. |
| `lps theme version pull` / `push` | The versions-only half: `pull` snapshots the installed themes into `loopress.json`, `push` installs the pins. `--force` downgrades or takes over. |
| `lps theme version rollback` | Restore the installed versions from the last snapshot. |
| `lps theme status` | Report version drift between the themes on WordPress and `loopress.json`. Exits non-zero on drift, so it can gate a CI job. With `--json`, the result lists what differs (`missing`, `wrongVersion`, `collisions` for a theme installed outside Loopress, `removed` for one dropped from `loopress.json`). |
| `lps theme activate [slug]` | Activate a theme, see below. |
| `lps theme style pull [path]` | Write the active theme's Global Styles to a `.json` file. |
| `lps theme style push [path]` | Push the local Global Styles file. |
| `lps theme style diff [path]` | What differs between the file and an environment, or between two with `--against`. Also part of [`lps diff`](/workflow/#lps-diff) (`--only theme-style`). Exits `0` when nothing differs, `1` on drift, `2` when the comparison failed. |
| `lps theme style rollback` | Restore the Global Styles from the snapshot saved before an earlier push. `--list`, `--to <id>`. |
| `lps theme child push` | Write every template, part and the [theme CSS](#theme-css) to the Loopress child theme. Stops when files of the child theme changed on the server, unless `--overwrite`. Refuses with "Nothing to push" when the project has no template, part or CSS directory. |
| `lps theme child list` | Show the child theme: active or not, its templates and parts, and those edited in the Site Editor. |
| `lps theme child diff` | What differs between `theme/templates/` + `theme/parts/` + [CSS](#theme-css) and the child theme, Site Editor edits included, and the other files of the child theme changed on the server since the last push. Also part of [`lps diff`](/workflow/#lps-diff) (`--only template`, `part`, `css`). |
| `lps theme child rollback` | Put back the child theme the last push replaced. |

### `lps theme activate`

Activate a theme, the Loopress child theme (`<parent>-loopress`, see [templates and parts](#templates-and-parts)) when you name none. Supports `--dry-run`, and asks for confirmation when the target is an environment of type `production`. Works on Loopress Light too, for a theme you name.

```bash
lps theme activate
lps theme activate twentytwentyfive --env staging
```

WordPress stores theme mods and Global Styles per theme, so a child that has none of its own yet starts from a copy of its parent's: the site looks the same after the switch. The child must exist first (`lps theme child push`), and the parent must be a block theme that isn't itself a child theme. The copied theme mods point at the parent's Additional CSS, so both themes share it, and no theme mod or Global Style changed on the child is copied back to the parent. Set `"activateChildTheme": true` in [`loopress.json`](/loopress-json/#plugins-and-themes) to have every template push keep the child active.

On a multisite network, only a theme enabled for the site can be activated, like in wp-admin: any other one is refused with a 403 until the network admin enables it. The Loopress child of an enabled theme is the exception, it is enabled for the site when it is activated.

## In wp-admin

Global Styles show in **Appearance > Editor > Styles**, templates and parts in **Appearance > Editor**, where a template edited in the Site Editor is flagged as customized (see above). The child theme appears under **Appearance > Themes**.

## Related

- [Pages](/pages/), which can pick one of your templates with its `template` key
- [WordPress Landing Page in Git: Pattern and Theme Styles](/cookbook/site-as-code/landing-page-block-pattern-theme-styles-wordpress/)
- [Astra vs Twenty Twenty-Five: 34% Fewer Queries on a Real Site](/blog/astra-to-twenty-twenty-five-performance/)
