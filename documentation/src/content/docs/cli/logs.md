---
title: lps logs
description: "Coming soon: read the end of the site's PHP log files from the terminal, or give them to an AI agent."
soon: true
---

Coming soon: `lps logs` will print the end of the PHP log of a site, the same lines as the Logs tab of the plugin. It only sends `GET` requests, and it needs no SSH, Loopress account or token. It needs [Loopress Full](/wordpress-plugin/), and the Application Password's user must be an administrator (a network administrator on a multisite).

```bash
lps logs
lps logs --since push
lps logs --since 10m --grep "Fatal error"
lps logs --source debug --lines 500 --env staging
```

## Options

| Option | What it does |
|--------|--------------|
| `--source` | `php` (default), `debug` (`wp-content/debug.log`, when it is another file), `profile` or `sample` (the request profiling logs) |
| `--since` | A duration (`30s`, `10m`, `2h`, `7d`) counted from the site's clock, a date (`2026-01-31`, `2026-01-31T14:00:00+01:00`, UTC without an offset), or `push` for the last push recorded on the site (from when it ended: lines logged while it ran can be older, use a duration to see them) |
| `--grep` | Keeps the entries holding this text, case ignored |
| `--lines` | Lines shown at most, the last ones (default 100) |
| `--json` | Returns `lines`, `notes`, `source`, `sources`, `since` and `environment` |

The oldest line comes first. A line with no date, such as a stack trace, belongs to the dated line above it for `--since` and `--grep`. Control characters and terminal escape sequences are removed.

## What it says, and what it does not

Only the last 512 KB of the file are read. Read the notes (printed on stderr) before concluding that there is no error:

- When the site has no readable PHP log, it says so. Set `WP_DEBUG` and `WP_DEBUG_LOG` to `true` in `wp-config.php` to get one.
- When `--since` goes further back than the first line read, it says from when the lines start.

## Privacy

Log lines hold text typed by visitors, such as URLs and user agents. The plugin removes secrets, emails and IP addresses before the lines leave the site, but other personal data can remain. The [MCP](/cli/mcp/) `logs` tool gives the lines to your agent, so to its model's provider: prefer a local or staging site.
