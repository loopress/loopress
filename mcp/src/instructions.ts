// Sent to the agent when it connects: what a Loopress project is, and where each file format
// is documented. Without it an agent writes plain WordPress code (a bare add_filter() in
// hooks/), which validate and push then reject. Links rather than inline formats, so
// this never drifts from the docs. Default directories, loopress.json can rename them.
export const SERVER_INSTRUCTIONS = `Loopress keeps a WordPress site's code and configuration as plain files in this project (loopress.json at its root), and these tools sync them with the site.

Each resource has a strict file format, different from plain WordPress code: read its page before writing or changing one of its files.
- hooks/ (actions, filters, cron): https://docs.loopress.dev/hooks/
- blocks/ (dynamic blocks, block.json + render.php): https://docs.loopress.dev/dynamic-blocks/
- routes/ (REST routes): https://docs.loopress.dev/routes/routes/
- apps/ (Vue, React or Svelte bundles): https://docs.loopress.dev/apps/
- snippets/ (Code Snippets or WPCode): https://docs.loopress.dev/snippets/
- acf/ (ACF field groups): https://docs.loopress.dev/acf/
- cpt/ (custom post types): https://docs.loopress.dev/custom-post-types/
- taxonomies/: https://docs.loopress.dev/taxonomies/
- meta/ (post meta): https://docs.loopress.dev/post-meta/
- roles/: https://docs.loopress.dev/roles/
- pages/ and theme/templates/, theme/parts/: https://docs.loopress.dev/pages/
- patterns/ (block patterns): https://docs.loopress.dev/block-patterns/
- theme/ (Global Styles): https://docs.loopress.dev/themes/#global-styles
- menus/: https://docs.loopress.dev/menus/
- options/: https://docs.loopress.dev/options/
- forms/: https://docs.loopress.dev/forms/
- plugins: https://docs.loopress.dev/plugins/

Choosing a resource (which one to use: https://docs.loopress.dev/which-one/):
- Fixed markup reused on several pages, with nothing to compute: a block pattern in patterns/.
- Markup computed on each render, shown in a template, part or page: a dynamic block in blocks/, not a shortcode registered in a hook nor a the_content filter (a block gets postId from its context, works in a Query Loop and loads its CSS only where it renders).
- Changing WordPress behaviour or data (actions, filters, cron): hooks/.
- Data fetched by front-end code: a REST route in routes/.
- An interactive front-end UI: apps/, mounted by a block or a page.
- Before adding a file, look at what the project already has in that folder and follow it.

To ship a change: edit the local files, run validate (it catches file format problems before push; the server still checks PHP syntax and class-name collisions), then the resource's _push tool, which dry runs before applying. Only resources with a _rollback tool can undo a push (hooks, blocks, routes, snippets, acf, menus, options, forms, patterns, roles, post types, taxonomies, meta, Global Styles, pages, templates and parts, plugins, theme versions, Composer dependencies, apps). An app rollback refuses when the push kept no copy of the previous build (too large, or the site could not give it back). A plugin, theme or Composer rollback that downgrades a package needs force: a downgrade does not undo database migrations.`
