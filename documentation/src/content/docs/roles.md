---
title: Roles
description: Declare custom WordPress user roles and their capabilities as JSON files in Git, the same on every environment.
edition: light
---

The `role` command group declares custom WordPress user roles in code: a "Client editor" that can edit pages but not plugins, a "Shop manager" for a store. Each role is one JSON file holding its name and its capabilities, and the Loopress plugin adds it on every request, so the role is identical on local, staging and production.

Only the role itself is versioned. Which users have it is content, set in wp-admin, and Loopress never pulls or pushes it.

A `roles/` file is data, never PHP, so roles work with both editions of the plugin, Loopress Light included.

## Quick example

```bash
# 1. Declare a role
mkdir -p roles && cat > roles/client-editor.json <<'EOF'
{
  "name": "Client editor",
  "capabilities": {
    "read": true,
    "edit_pages": true,
    "edit_published_pages": true,
    "publish_pages": true,
    "upload_files": true
  }
}
EOF

# 2. Commit it
git add roles/ && git commit -m "feat: add a client editor role"

# 3. Deploy it to WordPress
lps role push
```

"Client editor" now appears in the role dropdown of Users > Add New.

## File format

```
roles/
  client-editor.json
```

The file name is the role's slug: 1 to 50 lowercase letters, digits, `_` or `-`. WordPress's built-in roles (`administrator`, `editor`, `author`, `contributor`, `subscriber`) cannot be declared or replaced, they only take [extra capabilities](#granting-capabilities-to-a-built-in-role). Any `wp_` slug is reserved.

| Key | Required | Value |
|-----|----------|-------|
| `name` | Yes | The name shown in wp-admin |
| `capabilities` | No | An object mapping each capability to `true` (granted) or `false` (explicitly denied). Leave it out for a role with no capability. |

There is no inheritance: list every capability the role needs. WordPress documents the capabilities of each built-in role in [Roles and Capabilities](https://wordpress.org/documentation/article/roles-and-capabilities/), a good starting point to copy from. `lps validate` checks all of this before you push.

## Granting capabilities to a built-in role

A custom post type with its own `capabilities` is invisible to administrators and editors until they are granted those capabilities. A file named after a built-in role adds capabilities to it, and only that:

```json
// roles/administrator.json
{
  "grant": ["edit_places", "edit_others_places", "publish_places"]
}
```

`grant` is the only key allowed in these files: no `name`, no `capabilities`, and `grant` is refused on any other role. `lps validate` and the plugin both check it.

- **Additive only.** Loopress adds capabilities, it never takes one away from a built-in role. Granting one the role already has does nothing.
- **In memory, like the roles above.** The grant is applied on every request and never written to the saved roles, so another plugin calling `add_cap()` cannot make it drift into the database. Removing the file (`lps role rm administrator`) removes the grant.
- **`lps role list`** shows the built-in role with its grants, `lps role pull` writes back only the grants Loopress manages, never the role's own capabilities. Push and removal save a snapshot, so `lps role rollback` works as for any role.

See [Custom Post Types](/custom-post-types/) for the post type side.

## Behavior

- **Only what Loopress manages is pulled.** Roles created by a plugin are never written to `roles/`, and a built-in role is written only if it has grants. Local files no longer on WordPress are removed, see [pull mirrors the site](/concepts/#pull-mirrors-the-site).
- **A push never deletes a role** and never changes which users have it, and is refused if the role changed on WordPress since it was last read.
- **A role edited while the push runs is not overwritten.** Right before writing each role, the push compares it with the role it read when it started (the one saved for rollback), and WordPress refuses the write if it changes between that read and the write. A role edited on the site meanwhile fails with "changed while this push ran", the others are written. `--overwrite` skips the comparison.
- **`lps role rm` leaves users in place.** The stored role assignment remains, but a custom role is not shown in their profile and grants no capability until it's pushed again. Removing a built-in role's declaration only stops its additional Loopress grants: the native role and its capabilities remain. Capabilities from other roles and direct grants still apply.
- **Every push and removal saves a snapshot**, so `lps role rollback` puts it back, see [Rollback and Snapshots](/rollback/). If a push prints a snapshot warning, no snapshot was saved and it cannot be rolled back, so check for one before relying on rollback.

### How the role is stored

Loopress adds the role in memory on every request, it never writes it into WordPress's saved roles (the `wp_user_roles` option). Two consequences:

- **The file is the only source of truth.** Changes made to a Loopress role from a role editor plugin (Members, User Role Editor) are not kept. Change the file and push instead.
- **`lps role rm` really removes it.** Nothing is left behind in the database apart from the users' assignment.

A role with the same slug already saved on the site, created by hand or by a plugin, wins: the Loopress version is skipped, never overwritten, and shows a **Conflict** badge.

## Commands

Every command below also accepts the [common flags](/cli/common-flags/#common-flags): `--env`, `--json`, and `--yes` where it applies. They work exactly like their [`lps cpt`](/custom-post-types/#commands) counterparts.

| Command | What it does |
|---------|--------------|
| `lps role push [path]` | Create or update each role from `roles/*.json`. Never deletes a role, never changes which users have it. Refused if the role changed on WordPress since it was last read. |
| `lps role pull [path]` | Write the roles Loopress manages to `roles/<slug>.json`. Roles created by a plugin are never pulled, and a built-in role only with the grants Loopress manages. Local files no longer on WordPress are removed, see [pull mirrors the site](/concepts/#pull-mirrors-the-site). |
| `lps role list` | Every role on the site, where it comes from (Loopress, WordPress, a plugin) and how many users have it. |
| `lps role rm <slug>` | Stop registering a Loopress role. The stored assignment remains. A removed custom role is not shown in users' profiles and grants no capability until it's pushed again; removing a built-in role's declaration only stops its additional Loopress grants, the native role stays. Capabilities from other roles and direct grants still apply. The local file is left alone. Asks for confirmation, `--yes` skips it. Saves a snapshot: `lps role rollback` puts it back. |
| `lps role diff [path]` | What differs between `roles/` and an environment, or two environments with `--against`. Also part of [`lps diff`](/workflow/#lps-diff) (`--only role`). |
| `lps role rollback` | Restore the snapshot saved before an earlier push, see [Rollback and Snapshots](/rollback/). |

**Example `lps role list` output:**

```
administrator (Administrator): WordPress, 2 users, grants edit_places
editor (Editor): WordPress, 5 users
client-editor (Client editor): Loopress, 3 users
shop_manager (Shop manager): theme or plugin, 1 user
```

## In wp-admin

The **Config** tab of the Loopress admin page lists every role on the site, read-only: name, slug, source and number of users.

## Related

- [WordPress Client Editor Role in Git: Safe Custom Role](/cookbook/site-as-code/client-editor-role-wordpress/)
