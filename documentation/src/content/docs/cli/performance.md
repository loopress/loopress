---
title: Debug a slow or broken site
description: Find the costly endpoint, the file and the repeated query with lps performance, fix it, push, and check for new errors with lps logs.
---

`lps performance` (alias `lps perf`) shows what the Performance tab shows, from the terminal or through the [MCP server](/cli/mcp/). It needs Loopress Full, a plugin up to date, and an Application Password of an administrator. It only reads the site, so it asks for no confirmation.

```bash
lps performance
lps performance --since push
lps performance --since 24h --endpoint /loopress-api/v1/catalog
lps performance --json --env staging
```

Request profiling must be on (**Loopress > Settings**). A request is logged when it fails, when it takes longer than the threshold, or when it is part of the random sample.

## The loop

On a local or staging site:

1. `lps performance` names the costly endpoint, the repeated query, and the file and line of the route.
2. Edit the file in your project. The paths are those of the repository, following `loopress.json`.
3. `lps validate`, then push the resource, for example `lps route push`.
4. Send requests to the site, then `lps performance --since push` to see what was logged since.
5. `lps logs --since push` to check that nothing new fails. See [lps logs](/cli/logs/).

A request under the threshold is only logged when it is sampled, so an empty answer after a fix does not prove it worked. Turn the threshold down, or compare the queries of the response's `Server-Timing` header.

## What you get

Five rows per table in the terminal, fifty with `--json`: slow and failed endpoints, Loopress code, SQL queries run several times in one request, sampled traffic, outgoing HTTP calls and errors. The whole profile logs are read. Loopress's own requests are left out.

- `--since` takes a duration (`10m`, `24h`, `7d`), counted from the site's clock, a date (UTC without an offset) or `push`, the last push recorded on the site.
- `--endpoint` keeps the requests whose endpoint holds the text.

Traffic figures are estimates from a sample. Only requests that reach PHP are counted, so not a page served from a cache. Only the code Loopress runs is named, not the other plugins, the theme or the snippets. Query times and callers need debug mode.

Paths and queries go through the same redaction as the logs, which removes secrets, emails and IP addresses. Other personal data can remain, and with the MCP tool it reaches your model's provider: prefer a local or staging site.
