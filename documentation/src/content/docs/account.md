---
title: Loopress Account
description: Log in to the Loopress console to share projects between machines, and see your deployments.
---

Everything that pushes to or pulls from WordPress works without a Loopress account. An account adds what a single machine can't do on its own: sharing your project configuration between machines and a history of deployments in the console at [console.loopress.dev](https://console.loopress.dev).

## Log in

```bash
lps login
```

This opens `console.loopress.dev` in your browser. After you approve, the CLI stores an account token in `$XDG_DATA_HOME/loopress/auth.json`, or `~/.local/share/loopress/auth.json` if that variable is unset, and returns you to the terminal.

```bash
lps logout   # Remove the stored account token
```

## Share projects between machines

This command requires being logged in.

| Command | Description |
|---------|-------------|
| `lps project link` | Add the projects and environments one side lacks to the other, both ways. It brings down the projects and environments Loopress has and your config lacks (useful when setting up a new machine), without asking. It links a local project or environment to the cloud one with the same name after a confirmation, and sends up the ones Loopress has no match for without asking, and remembers the ids locally. It never updates a URL that differs between the two. Run it again after adding projects or environments: it only touches what differs, and prints "Nothing to do" when both sides match. Loopress holds no Application Password, so run `lps project config` for each environment brought down. Your Application Passwords never leave your machine. `lps project config` offers the sending step when you are logged in. |

## Logging in is your consent

Nothing leaves your machine for Loopress until you say yes. Logging in, with `lps login` or by setting `LOOPRESS_ACCOUNT_TOKEN`, is that yes: it is your consent to send the deployment records, drift reports and plugin audit reports described below, for the sites you linked to Loopress only. `lps login` prints that list when you log in. Without an account token, no deployment record, drift report or plugin audit report is sent and nothing else changes: every command works the same. Crash reports are a separate setting, off until you opt in. No credential (Application Password, account token) and no content (posts, options values, file contents, patches) is ever part of what is sent.

To stop, run `lps logout` and make sure `LOOPRESS_ACCOUNT_TOKEN` is unset: if both a stored login and the variable are present, either one is enough to keep sending. The next command sends nothing.

## Deployment history

When an account token is available, each real push is reported to the console (target URL and success or failure). Each record carries the target URL, the status, the command that ran (for example `theme:push`), and, when the project is a Git repository, the current commit hash, its subject line and whether the working tree had uncommitted changes before the push wrote anything. Nothing else from your repository is sent, and outside a Git repository the commit is simply omitted. This is best effort: it never blocks or fails a push. Only an environment linked to Loopress is reported (`apiEnvironmentId` in your config, set by `lps project link`). For any other site nothing is sent, not even the URL: the CLI prints a one-line hint, once per command, and tells you to run `lps project link`. Drift reports and plugin audit reports follow the same rule.

A full `lps push` sends a single record, with command `push` and a `steps` list: each step (`acf:push`, `option:push`...) with its status, pushed, skipped or failed, in push order. When a step fails the record is sent with a failure status, ending at that step. A resource pushed alone (`lps acf push`) keeps its own record, without steps. The console is contacted once per `lps push`, with a 3-second timeout.

After a successful `lps plugin push` (a full `lps push` runs it as a step), the deployment record also carries the plugins listed in `loopress.json`: for each one the slug, the pinned version and whether it must be active. Other commands send no plugin list.

## Plugin audit reports

When an account token is available and the environment is linked, `lps plugin audit` also sends its result to the console once it has printed it: the target URL, and for each advisory only the plugin slug, its version, the CVE, the severity, the fixed version and the title, plus the health notes. This is best effort with a 3-second timeout: it never changes the output or the exit code, and without an account token nothing is sent.

## Drift reports

When an account token is available and the environment is linked, `lps diff` also sends its result to the console once it has printed it: the target URL, the verdict (`clean`, `drift` or `inconclusive`), the exit code, and for each difference only the resource, the id and the kind of change (`added`, `removed` or `changed`). File contents and patches are never sent. Comparing two environments with `--against` is not reported. This is best effort with a 3-second timeout: it never changes the exit code or the `--json` output, and without an account token nothing is sent.

## Account token for CI

A CI runner can't run `lps login`. Create an account token at [console.loopress.dev/settings?tab=tokens](https://console.loopress.dev/settings?tab=tokens) and expose it as the `LOOPRESS_ACCOUNT_TOKEN` environment variable: the CLI uses it in place of the stored login token. The former name `LOOPRESS_TOKEN` still works but prints a deprecation warning. See [CI/CD Integration](/ci/#deploying-to-a-real-environment).

The account token is unrelated to the `appPassword` field of each environment in `config.json`, which is the WordPress Application Password of that site.
