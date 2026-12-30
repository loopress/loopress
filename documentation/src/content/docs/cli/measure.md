---
title: lps measure
description: "Coming soon: time a REST route from the terminal, with its SQL queries and the code that costs the most, to check that a fix worked."
soon: true
---

Coming soon: `lps measure` will time a REST route on demand. It sends `GET` requests one after the other with your Application Password and reads the `Server-Timing` header the plugin adds for administrators ([Request profiling](/performance-and-logs/#request-profiling)). It needs no Loopress account or token, and works with Loopress Light too.

```bash
lps measure /loopress-api/v1/catalog
lps measure "/wp/v2/posts?per_page=50" --count 10 --env staging
lps measure /loopress-api/v1/catalog --json
```

## Check a fix

A request faster than the profiling threshold is only logged when it is sampled, and a local or staging site has little traffic. So measure the route yourself:

1. `lps measure /loopress-api/v1/catalog`, and note the number of SQL queries.
2. Fix the file, then `lps route push`.
3. Measure the same route again.

**Compare the number of queries**: times move from one run to the next.

## What it prints

- The status, the number of SQL queries, the median and the slowest time on the site.
- The first request apart: it is often slower (cold cache), so it is not in the median.
- Each piece of code Loopress runs: calls, time, and its own queries, as medians over the requests that report it, with their number when some do not. The header holds the 10 costliest ones, and the output says when the list is full. Other plugins and the theme are not named.

`--count` sets the number of requests, 1 to 20 (5 by default).

Requests run as the account of the Application Password: a visitor can get another answer, or a cached one.

## When it fails

- A `4xx` or `5xx` answer is shown, the command stops sending and exits `1`.
- A redirect is not followed, so that your Application Password goes to no other address. It exits `1` too. The target is shown without its query string and credentials.
- Without the header (a proxy removes it, or the user is not an administrator), only the time seen by the CLI is printed, network included. When only some answers miss it, the times are still the CLI's, and the query counts and code come from the other answers, which the output says.

## What it accepts

A path under `/wp-json`, with or without that prefix. A full URL, `..` and the `_method` parameter (WordPress would run another method than `GET`) are refused. Pages, `admin-ajax.php`, WP-Cron and `POST` routes cannot be measured.

With `--json` it returns `ok`, `environment`, `url`, `route`, `runs` (each request with its `status`, the time seen by the CLI `ms`, and the header's `timing`), `first` and `summary` (`medianMs`, `slowestMs`, `source`, `queries`, `code`, `codeListFull`).
