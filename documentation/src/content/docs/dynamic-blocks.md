---
title: Dynamic Blocks
description: Dynamic blocks in Git, as block.json and render.php folders in blocks/ pushed with lps block. A push never deletes a block.
edition: full
---

The `block` command group deploys dynamic blocks: a piece of HTML rendered by PHP on every request, with its own attributes, CSS and JS. One folder per block in `blocks/`, in WordPress's own block format (`block.json` + `render.php`), registered by the Loopress plugin as `loopress/<slug>`.

## When to use a block

| You need | Use |
|---|---|
| Fixed markup reused on several pages | a [block pattern](/block-patterns/) |
| An interactive React, Vue or Svelte app | a [single-page app](/apps/) |
| To change WordPress's behavior (a filter, an admin column, a cron) | a [hook](/hooks/) |
| HTML built from the database on every request, with its own CSS and JS | a dynamic block |

Compared with a shortcode in a hook, a block:

- **loads its JS only on pages where it renders**, not site-wide, and its CSS too, except on a classic theme before WordPress 6.9, which loads it on every page;
- **takes typed attributes**: `<!-- wp:loopress/featured-scenes {"limit":3} /-->`;
- **works inside a Query Loop**: it receives each item's `postId` through its context, where a shortcode only ever sees the page's own post (see [pages](/pages/));
- **lives in one folder**, easy to read and to remove.

`render.php` is PHP that runs on the site, so dynamic blocks are part of Loopress Full, like hooks.

For the other resources that ship code or HTML, see [Which one to use](/which-one/).

## Quick example

```bash
# 1. Write the block (block.json and render.php, see File format below)
mkdir -p blocks/featured-scenes

# 2. Place it in a template or a page: add this line to your existing
#    theme/templates/archive-interactive-scenes.html, inside its current markup
#    (a new file would replace the inherited archive template, listing included)
#    <!-- wp:loopress/featured-scenes {"limit":3} /-->

# 3. Commit and deploy (lps push sends blocks before templates and pages)
git add blocks/ theme/ && git commit -m "feat: featured scenes block"
lps block push && lps theme child push
```

## File format

```
blocks/
  featured-scenes/
    block.json    # required
    render.php    # required
    style.css     # optional, front end and editor
    view.js       # optional, ES module, front end only
```

A block folder holds only these four files. Its name is the block's slug: lowercase letters, digits and hyphens, starting with a letter.

### block.json

The [standard WordPress `block.json`](https://developer.wordpress.org/block-editor/reference-guides/block-api/block-metadata/). Its `name` must be `loopress/<folder name>`. Assets are referenced with `file:./`, as in a plugin (leave out `style` or `viewScriptModule` when the folder has no such file):

```json
{
  "apiVersion": 3,
  "name": "loopress/featured-scenes",
  "title": "Featured scenes",
  "category": "widgets",
  "attributes": {
    "limit": {"type": "number", "default": 3}
  },
  "usesContext": ["postId"],
  "style": "file:./style.css",
  "viewScriptModule": "file:./view.js"
}
```

Loopress fills in two defaults:

- **`version`**: when you don't set one, the time of the last push, so browsers pick up a new `style.css` or `view.js` right away.
- **`"supports": {"inserter": false}`**: the block is placed in `pages/` and `theme/` files, not picked from the editor's inserter.

A block with no editor script isn't known to the editor at all. To pick it from the inserter, with a server-rendered preview, set `"supports": {"inserter": true, "autoRegister": true}` (WordPress 7.0 and later).

### render.php

The WordPress template contract: `$attributes`, `$content` and `$block` are in scope, and whatever it prints is the block's HTML. No class, no attributes: it's a template, not a hook. Don't declare a named function in it: the template is included once per block instance, so a page using the block twice would be a fatal "Cannot redeclare", and the push is refused. Put a helper in a [hook](/hooks/) class as a method (static if needed), or use a closure.

```php
<?php
$scenes = get_posts([
    'post_type'      => 'interactive-scenes',
    'meta_key'       => '_featured',
    'posts_per_page' => $attributes['limit'],
]);
?>
<div <?= get_block_wrapper_attributes(['class' => 'featured-scenes']) ?>>
    <?php foreach ($scenes as $scene): ?>
        <a href="<?= esc_url(get_permalink($scene)) ?>"><?= esc_html(get_the_title($scene)) ?></a>
    <?php endforeach; ?>
</div>
```

Inside a Query Loop, `$block->context['postId']` is the current item (declare `"usesContext": ["postId"]` in `block.json`).

A helper shared by several blocks belongs in a [hook](/hooks/) file: hooks load before blocks register.

### style.css and view.js

Plain files, served as they are. Loopress doesn't build anything: a block that needs a bundler builds before `lps block push`. `view.js` is loaded as an ES module on the pages where the block renders.

It can import WordPress's own script modules, `@wordpress/interactivity` first of all, or one that a plugin registers. Loopress reads the imports of `view.js` and declares them, there is no `view.asset.php` to write:

```js
import {store, getContext} from '@wordpress/interactivity'

store('loopress/quote', {
  actions: {
    change(event) {
      getContext().surface = Number(event.target.value)
    },
  },
})
```

For the [Interactivity API](https://developer.wordpress.org/block-editor/reference-guides/interactivity-api/), also set `"supports": {"interactivity": true}` in `block.json`, so WordPress fills in the `data-wp-*` attributes of `render.php` on the server. A module that nothing registers on the site stops `view.js` from loading. This needs WordPress 6.5 or later.

## Behavior

Errors never break the page:

- **A block that can't load** (invalid `block.json`, a `name` that isn't `loopress/<slug>`, a name another plugin already registered) is skipped. `lps block list` shows why.
- **A `render.php` that throws** renders nothing in place of the block, the rest of the page renders normally. The error is logged, and `lps block list` shows the last one until the block is pushed again.

`lps block push` checks every folder first (required files, `name`, every `file:./` path exists), and the site refuses a `render.php` with a PHP syntax error, so most mistakes never reach the site. `lps validate` runs the same local checks. Every file of a block folder must be UTF-8, excluded ones too.

### Not supported

- **Static blocks** (a `save()` function in JS): their HTML is frozen into the content, a [block pattern](/block-patterns/) does the same with less.
- **A custom editor UI** (`editorScript`, an `edit()` function): at most the server-rendered preview `autoRegister` gives. Loopress pages and templates are written as files, not edited in wp-admin.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--dry-run`, `--json` and `--yes`, each where it applies.

| Command | What it does |
|---------|--------------|
| `lps block pull [path]` | Write the blocks Loopress manages to `blocks/<slug>/`. Each block folder is replaced as a whole. A local block the site had at your last pull or push and no longer has is removed, one you created and never pushed is kept, see [pull mirrors the site](/concepts/#pull-mirrors-the-site). |
| `lps block push [path]` | Create or update each block from `blocks/<slug>/`, each one replaced as a whole. Never deletes a block. Refused if the block changed on WordPress since your last push. |
| `lps block list` | The blocks Loopress registers, with their load and render errors. |
| `lps block diff [path]` | What differs between `blocks/` and an environment, or two environments with `--against`. Also part of [`lps diff`](/workflow/#lps-diff) (`--only block`). |
| `lps block rm <slug>` | Remove a block from WordPress. A `wp:loopress/<slug>` left in a page or template renders nothing until it's pushed again: the command warns when your `pages/`, `theme/templates/`, `theme/parts/` or `patterns/` files still use it. Local files are left alone. It saves a snapshot, `lps block rollback` puts the block back. |
| `lps block rollback` | Restore the snapshot saved before an earlier push, see [Rollback and Snapshots](/rollback/). |

The folder is `blocks/` by default, `blockDir` in [`loopress.json`](/loopress-json/) changes it.

## In wp-admin

Loopress adds no screen for blocks. By default a block is not offered in the editor's inserter: it is placed by hand in `pages/` and `theme/` files. To pick it from the inserter, with a server-rendered preview, set `"supports": {"inserter": true, "autoRegister": true}` in `block.json` (WordPress 7.0 and later).

## Related

- [Which one to use](/which-one/)
- [Block Patterns](/block-patterns/)
- [Pages](/pages/)
