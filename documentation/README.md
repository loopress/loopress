# Loopress documentation

Source of [docs.loopress.dev](https://docs.loopress.dev), built with [Astro Starlight](https://starlight.astro.build).

```bash
pnpm --filter @loopress/documentation dev     # local dev server on localhost:4321
pnpm --filter @loopress/documentation build   # production build into dist/
```

## Layout

| Path | Content |
|------|---------|
| `src/content/docs/` | Every page, one `.md`/`.mdx` file per route |
| `src/content/docs/blog/` | Blog posts (`starlight-blog`) |
| `src/content/docs/cookbook/` | Cookbook recipes, one folder per category |
| `src/content.config.ts` | Frontmatter schema, including the Loopress-specific fields below |
| `src/components/MarkdownContent.astro` | Renders the edition note, the cookbook intro, video and closing CTA |
| `astro.config.mjs` | Sidebar |
| `vercel.json` | Redirects |

The sidebar is maintained by hand in `astro.config.mjs`: add every new page there. When a page moves or is removed, add a redirect from its old URL in `vercel.json`.

## Writing a page

- **Edition.** On a resource page, set `edition: full` (Loopress Full only) or `edition: light` (both editions) in the frontmatter. The note at the top of the page is rendered from it, don't write one by hand.
- **Shared rules live once.** The common flags (`--env`, `--dry-run`, `--yes`, `--overwrite`, `--json`) are documented in `cli/common-flags.md`, how `pull` removes local files and why to pull before editing in `concepts.md`. Link to them instead of repeating them. Rollback is documented in `rollback.md`, the aggregate commands in `workflow.md`, every `loopress.json` field in `loopress-json.md`.
- **Titles** are in Title Case and say which feature they belong to (`Composer CLI`, not `CLI`). Sidebar labels can stay short.
- **Description** of a resource page: what it puts in Git, as which files, and the limit that matters if there is one ("Terms stay content."). At most 165 characters.
- **Readable alone.** A reader can land on any page with no context: the intro names the resource and its command group, no "see above" or "like the previous page" across pages, no "works like its counterpart" in place of the facts, and every example names its file.
- **Cookbook recipes** set `kind` (`route`, `snippet` or `app`) and optionally `youtubeId`.
- Never use the em dash. Use a comma, a period, or rephrase.

### Resource pages

The `##` headings are these, in this order. `scripts/check-structure.mjs` fails the build otherwise, and lists the exceptions. Anything else is a `###` under one of them.

1. Intro (no heading): one sentence that says what the resource puts in Git and in which files, then the requirements.
2. `## When to use ...`, only where readers hesitate between resources.
3. `## Quick example`: one file, one push, the result.
4. `## File format`
5. `## Behavior`: what push and pull do here, what is refused, what stays content.
6. `## Commands`: one table, in the order pull, push, list, diff, rm, rollback, then the resource's own commands. A `###` only for a command with an option or a behavior of its own. A flag that works the same everywhere is a link to `/cli/common-flags/`, never a repeated row.
7. `## In wp-admin`, only if the resource shows there. If it doesn't, one line in Behavior says so.
8. `## Related`

When a CLI command changes, also update the page documenting it, the table in `cli/index.md`, and the MCP tool table in `cli/mcp.md`.
