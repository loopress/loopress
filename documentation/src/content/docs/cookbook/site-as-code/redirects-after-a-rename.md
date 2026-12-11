---
title: "WordPress Redirects After a Rename: A Hook in Git"
description: "Keep old URLs working after a page is renamed or a custom post type or taxonomy changes its rewrite slug, with a 301 redirect hook pushed from Git."
kind: site
---

Some changes in your repository change a public URL, and WordPress does not redirect the old one:

- **A `rewrite.slug` change** in `cpt/*.json` or `taxonomies/*.json` moves every URL of the type. `books/dune/` becomes `livres/dune/`, and `/books/` itself stops answering. No SEO plugin redirects a whole prefix on its own.
- **A renamed page file.** A page's identity is its file name, so renaming `pages/legal-notice.html` to `pages/mentions-legales.html` creates a new page. `lps page push` never trashes the old one, so the old URL keeps answering until someone trashes that page in wp-admin, and from then on it returns a 404. Pages are not covered by WordPress's own old-slug redirect either, which skips them.

`lps cpt push` and `lps taxonomy push` print one warning per prefix that stops answering, on a dry run too, and `brokenUrls` in `--json`:

```
/books/ will return 404 after this push. Add a redirect: https://docs.loopress.dev/cookbook/site-as-code/redirects-after-a-rename/
```

It is a warning only, some renames are intended. WordPress keeps no redirect table you could put in Git. Its native way is code: `wp_safe_redirect()` on `template_redirect`. A [hook](/hooks/) file is that code, pushed from Git like the rest of the site. Only the Loopress plugin is needed, no Composer package.

## The project

```
client-site/
  loopress.json
  cpt/
    book.json
  hooks/
    redirects.php
```

## The hook

```php title="hooks/redirects.php"
<?php

declare(strict_types=1);

use Loopress\Hooks\Attribute\Action;

class Redirects
{
    // Old path prefix => new path prefix, both without the site's own base.
    private const MAP = [
        '/books/' => '/livres/',
        '/legal-notice/' => '/mentions-legales/',
    ];

    #[Action('template_redirect')]
    public function redirectOldPaths(): void
    {
        // Only a path that no longer answers: the old URL keeps working until the rename lands.
        if (!is_404()) {
            return;
        }

        $path = (string) wp_parse_url(esc_url_raw(wp_unslash($_SERVER['REQUEST_URI'] ?? '/')), PHP_URL_PATH);
        $path = trailingslashit($path);

        foreach (self::MAP as $from => $to) {
            if (str_starts_with($path, $from)) {
                wp_safe_redirect(home_url($to . substr($path, strlen($from))), 301);
                exit;
            }
        }
    }
}
```

A prefix match keeps the rest of the URL: `/books/dune/` goes to `/livres/dune/`, `/books/` to `/livres/`. For a single renamed page, `/legal-notice/` goes to `/mentions-legales/`.

On a site in a subdirectory, WordPress's `REQUEST_URI` includes that directory: strip it from `$path` with `wp_parse_url(home_url(), PHP_URL_PATH)` first.

## Push and check

```bash
lps hook push
lps cpt push
curl -sI https://example.com/books/dune/ | grep -i '^location'
```

The old path answers `301` with a `Location` of `/livres/dune/`. Push the hook first: it only acts on a 404, so until the rename lands the old path answers as before, and from then on it redirects.

## With an SEO plugin

Rank Math and Yoast Premium have their own redirect manager, which also does this. Their redirects live in the site's database, outside Git: they are not reviewed, not versioned and not the same on every environment. The hook above is the version that stays in your repository.

## Related

- [Custom Post Types](/custom-post-types/) and [Taxonomies](/taxonomies/)
- [Pages](/pages/)
- [Hooks](/hooks/)
