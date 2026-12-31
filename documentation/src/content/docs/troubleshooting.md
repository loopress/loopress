---
title: Error Messages
description: The error messages the CLI prints that apply to every command, what causes each one and how to fix it. Search for the first words of your message.
---

Each entry is keyed by the first words of the message, as the CLI prints it. Errors that belong to one resource are described on that resource's page, in its Behavior section.

## `loopress.json is not valid JSON` / `loopress.json must be a JSON object`

```
loopress.json is not valid JSON. Fix or delete it, then run `lps init` again.
loopress.json must be a JSON object. Fix or delete it, then run `lps init` again.
```

The `loopress.json` at the root of your project is not parseable, or is valid JSON that is not an object (an array, a string). Fix the file, see [loopress.json](/loopress-json/) for its format, or delete it and run `lps init`. `lps validate` reports the first case too. `lps plugin push` checks the plugin entries of the file and fails with `Invalid loopress.json: <problems>. Fix it, then push again.`: fix the listed problems.

## `lps init asks its questions interactively and needs a terminal`

```
lps init asks its questions interactively and needs a terminal. In CI or scripts, commit a loopress.json instead ...
lps project config asks its questions interactively and needs a terminal. Configure the project on your machine, then use environments in CI with --env.
```

`lps init` and `lps project config` prompt for answers and refuse to run without a TTY. In CI, commit a `loopress.json` and pass the site with `--env`, see [Common Flags, Dry Runs and CI](/cli/common-flags/).

## `Project "x" has no "local" environment, pass --env to pick one`

```
Project "x" has no "local" environment, pass --env to pick one. Available: staging, production
```

Without `--env`, a command targets the environment named `local`, or the only environment when the project has just one. With several environments and none called `local`, it cannot pick for you. Pass `--env <name>`, see [Concepts](/concepts/). `lps dev` always targets `local`, add one with `lps project config`.

## `Invalid site URL`

```
Invalid site URL: <url>
```

The `url` of the environment is not an absolute URL. Check it with `lps project list` (the URL is in your machine's config, never in `loopress.json`) and replace it: remove the environment with `lps project rm`, then run `lps project config`. The URL needs its scheme, for example `https://example.com`.

## `Could not fetch existing projects from the API` / `No API environment id resolved` / `No API project id resolved`

```
Could not fetch existing projects from the API, will create everything as new: <reason>
No API environment id resolved for "<env>" (action: <action>)
No API project id resolved for "<project>" (action: <action>)
```

These come from `lps project link`, which talks to the Loopress API: see [Loopress Account](/account/). The first is a warning: the API did not answer, so the link plans every project as new, check the plan before accepting it. The other two mean the API did not return an id for a project or environment it was asked to create or match. Both are cloud failures only: your local config and every push, pull and rollback keep working. Run `lps login` again, then retry the command.

## `WordPress did not return a password when creating the new application password`

```
WordPress did not return a password when creating the new application password on <url>.
```

`lps project rotate` asks WordPress for a new application password and got an answer without one. Application passwords may be disabled on the site (a security plugin, `wp_is_application_passwords_available`), see [Application Passwords](/application-passwords/). The old password is not replaced: fix the cause and run the command again.

## `No "wordpress-plugin@*" release found`

```
No "wordpress-plugin@*" release found in <repository>.
```

`lps project config` downloads the Full plugin from the latest `wordpress-plugin@*` release on GitHub and found none: GitHub was unreachable or rate limited, or the lookup was blocked by a proxy. Retry later, or install the plugin from the [releases](/releases/) page by hand.

## `Snapshot entry "x" is not an object` / `has a non-string "code"`

```
Snapshot entry "<id>" is not an object.
Snapshot entry "<id>" has a non-string "code".
```

A rollback read a snapshot that does not have the expected shape. Snapshots are written by the CLI and must not be edited by hand. Local ones are in `.loopress/snapshots/<resource>/<environment>/<id>.json` at the root of your project, see [Where snapshots live](/rollback/#where-snapshots-live). Delete the corrupt file: the next rollback falls back to the snapshots kept on the site. Or pick another snapshot with `--list` and `--to <id>`.

## `Invalid composer.json`

```
Invalid composer.json: <reason>
```

The `composer.json` of the project is not valid JSON or does not have the shape Loopress expects. Fix it with `composer validate` and run the command again, see [Composer](/composer/).

## `On a multisite network, only a super admin can change code or themes with Loopress`

```
Request refused (403) on <url>: On a multisite network, only a super admin can change code or themes with Loopress: ...
```

The site is part of a multisite network and the user of the application password is not a super admin. Hooks, REST routes, blocks, apps, Composer dependencies and themes are shared by every site of the network, so only a super admin can push them. Use an application password of a super admin, see [Multisite](/wordpress-plugin/#multisite).
