---
title: CLI Commands
description: Every Loopress CLI command, grouped by topic, with a link to its full documentation.
---

The Loopress CLI (`lps`) is a Node.js command-line tool. It connects to the WordPress REST API exposed by the [Loopress plugin](/wordpress-plugin/) and syncs your site's code and configuration with local files you commit to Git. To install it, see [Getting Started](/getting-started/). The rules shared by every command (`--env`, `--dry-run`, `--yes`, `--json`, how pull and push treat your files) are on the [Concepts](/concepts/) page.

Run `lps <command> --help` for the exact arguments and flags of any command.

## Setup and diagnostics

| Command | Description |
|---------|-------------|
| [`lps init`](/cli/init/) | Create a `loopress.json` config file interactively |
| [`lps status`](/cli/status/) | Show which project and environment commands will target |
| [`lps doctor`](/cli/doctor/) | Diagnose connectivity, plugin, credential and hook problems |
| [`lps smoke`](/cli/smoke/) | Request the home page and every page Loopress manages, and read the hook runtime errors |
| [`lps validate`](/workflow/#lps-validate) | Check local tracked files are push-ready, without contacting WordPress |
| [`lps eject`](/cli/eject/) | Turn the project into one standard WordPress plugin, to leave Loopress |
| [`lps telemetry enable` / `disable`](/cli/common-flags/#error-reporting) | Turn crash reporting to Sentry on or off |

## Projects and environments

| Command | Description |
|---------|-------------|
| [`lps project config`](/concepts/#configuring-an-environment) | Add or update a WordPress project environment |
| [`lps project list`](/concepts/#projects-and-environments) | List configured WordPress projects |
| [`lps project switch`](/concepts/#targeting-an-environment) | Switch the active project |
| [`lps project rm`](/concepts/#projects-and-environments) | Remove one or more WordPress projects or environments |
| [`lps project export`](/concepts/#exporting-an-environment-for-ci) | Print a config holding one environment, to store as a CI secret |
| [`lps project rotate`](/concepts/#projects-and-environments) | Rotate the WordPress Application Password of an environment |

## Every resource at once

| Command | Description |
|---------|-------------|
| [`lps pull`](/workflow/#lps-pull) | Pull every resource from WordPress |
| [`lps push`](/workflow/#lps-push) | Push every resource to WordPress |
| [`lps diff`](/workflow/#lps-diff) | Compare local files with an environment, or two environments. Exits 1 on drift |
| [`lps promote`](/promote/) | Copy every tracked resource from one environment to another |
| [`lps content copy`](/workflow/#lps-content-copy) | Replace the local site's content with an environment's |
| [`lps dev`](/workflow/#lps-dev) | Watch files and push each change to the `local` environment |

## Features

Each feature syncs one kind of WordPress data as files. Most share the same subcommands: `pull`, `push`, `list`, `diff`, and [`rollback`](/rollback/).

| Command group | Subcommands | Feature |
|---------------|-------------|---------|
| `lps snippet` | `pull` `push` `list` `diff` `rm` `rollback` | [Snippets](/snippets/) |
| `lps hook` | `pull` `push` `list` `diff` `rm` `rollback` | [Hooks](/hooks/) |
<<<<<<< Updated upstream
| `lps route` | `pull` `push` `list` `diff` `rm` `rollback` | [REST routes](/routes/#commands) |
| `lps app` | `pull` `push` `list` `rm` `rollback` | [Single-Page Apps](/apps/#commands) |
=======
| `lps route` | `pull` `push` `list` `diff` `rm` `rollback` | [REST routes](/routes/cli/) |
| `lps app` | `pull` `push` `list` `rm` `rollback` | [Single-Page Apps](/apps/cli/) |
>>>>>>> Stashed changes
| `lps page` | `push` `list` `diff` `rollback` | [Static Pages](/pages/) |
| `lps pattern` | `pull` `push` `list` `diff` `rm` `rollback` | [Block Patterns](/block-patterns/) |
| `lps block` | `pull` `push` `list` `diff` `rm` `rollback` | [Dynamic Blocks](/dynamic-blocks/) |
| `lps acf` | `pull` `push` `list` `diff` `rollback` | [ACF](/acf/) |
| `lps form` | `pull` `push` `list` `diff` `rollback` | [Forms](/forms/) |
| `lps menu` | `pull` `push` `list` `diff` `rollback` | [Menus](/menus/) |
| `lps cpt` | `pull` `push` `list` `diff` `rm` `rollback` | [Custom Post Types](/custom-post-types/) |
| `lps taxonomy` | `pull` `push` `list` `diff` `rm` `rollback` | [Taxonomies](/taxonomies/) |
| `lps meta` | `pull` `push` `list` `diff` `rm` `rollback` | [Post Meta](/post-meta/) |
| `lps role` | `pull` `push` `list` `diff` `rm` `rollback` | [Roles](/roles/) |
| `lps option` | `add` `pull` `push` `list` `diff` `rm` `rollback` | [Options](/options/) |
| `lps plugin` | `add` `pull` `push` `status` `audit` `outdated` `update` `rollback` | [Plugins](/plugins/) |
| `lps theme` | `add` `pull` `push` `status` `activate`, `version pull/push/rollback` | [Themes](/themes/) |
| `lps theme style` | `pull` `push` `diff` `rollback` | [Theme Styles](/themes/#global-styles) |
| `lps theme child` | `push` `list` `diff` `rollback` | [Templates and parts](/themes/#templates-and-parts) |
| `lps composer` | `init` `pull` `push` `rollback` | [Composer](/composer/cli/) |

Every `rm` also answers to `remove` (`lps app remove`, `lps option remove`...), for existing scripts.

## Loopress account

| Command | Description |
|---------|-------------|
| [`lps login` / `logout`](/account/#log-in) | Log in to or out of the Loopress console |
| [`lps project link`](/account/#share-projects-between-machines) | Add the projects and environments missing on either side, both ways |

Looking for what changed in a version? See the [releases](/releases/).

Connecting an AI agent instead of a human? The [MCP server](/cli/mcp/) exposes these commands as tool calls.
