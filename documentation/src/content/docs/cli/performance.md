---
title: Debug a slow or broken site
description: "Coming soon: find the costly endpoint, the file and the repeated query with lps performance, fix it, push, and check for new errors with lps logs."
soon: true
---

Coming soon: `lps performance` (alias `lps perf`) will show what the Performance tab shows, from the terminal or through the [MCP server](/cli/mcp/). It needs Loopress Full, a plugin up to date, and an Application Password of an administrator. It only reads the site, so it asks for no confirmation.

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
2. [`lps measure`](/cli/measure/) on that endpoint, for example `lps measure /loopress-api/v1/catalog`, and note the number of SQL queries.
3. Edit the file in your project. The paths are those of the repository, following `loopress.json`.
4. `lps validate`, then push the resource, for example `lps route push`.
5. Measure the same route again and compare the number of queries: times move from one run to the next.
6. `lps logs --since push` to check that nothing new fails. See [lps logs](/cli/logs/).

`lps measure` only sends `GET` requests to REST routes. For a page, `admin-ajax.php`, WP-Cron or a `POST` route, send requests to the site after the push, then run `lps performance --since push`. A request under the threshold is only logged when it is sampled, so an empty answer there does not prove the fix worked.

## What you get

Five rows per table in the terminal, fifty with `--json`: slow and failed endpoints, Loopress code, SQL queries run several times in one request, sampled traffic, outgoing HTTP calls and errors. The whole profile logs are read. Loopress's own requests are left out.

- `--since` takes a duration (`10m`, `24h`, `7d`), counted from the site's clock, a date (UTC without an offset) or `push`, the last push recorded on the site.
- `--endpoint` keeps the requests whose endpoint holds the text.

Traffic figures are estimates from a sample. Only requests that reach PHP are counted, so not a page served from a cache. Only the code Loopress runs is named, not the other plugins, the theme or the snippets. Query times and callers need debug mode.

Paths and queries go through the same redaction as the logs, which removes secrets, emails and IP addresses. Other personal data can remain, and with the MCP tool it reaches your model's provider: prefer a local or staging site.
