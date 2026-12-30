---
title: Performance and Logs
description: "Coming soon: find the slow or failing WordPress requests and the code behind them, and read the site's logs from wp-admin or the terminal."
soon: true
---

Coming soon: Performance and Logs will show which requests of your WordPress site are slow or failing, which code is behind them, and what the logs say. Both will be part of Loopress Full. There is no date yet, releases are announced in the [changelog](https://loopress.dev/changelog).

The two read the same files and are used together: **Performance** sums up the request logs, **Logs** shows their lines and those of the PHP log.

## What you will get

- **The Performance tab** in wp-admin: slow and failed requests per endpoint and per piece of code, the errors, the sampled traffic per endpoint, the SQL queries repeated within a request, and the outgoing HTTP calls per host. Debug mode and the share of requests sampled will be set there. Administrators only (on a multisite, network administrators only)
- **The Logs tab** in wp-admin: the end of the site's PHP log or of the profile logs (the last 512 KB, newest first, with a filter), with [secrets removed](#what-is-removed-from-the-logs). Read-only, administrators only (on a multisite, network administrators only). Web server access logs are out of PHP's reach and will not be shown
- **[`lps performance`](/cli/performance/)**: what the Performance tab shows, from the terminal
- **[`lps logs`](/cli/logs/)**: the end of the PHP log or of the profile logs, from the terminal
- **[`lps measure`](/cli/measure/)**: the time and SQL queries of a REST route, measured now

Loopress Light will only get the `Server-Timing` header on REST responses and `lps measure`, which reads it. The request logs, the two tabs, `lps performance` and `lps logs` will need Loopress Full.

On the website: [Performance](https://loopress.dev/features/performance) and [Logs](https://loopress.dev/features/logs).

## Request profiling

Coming soon: the rest of this page describes how request profiling will work once released.

The plugin times the code it runs for you: each [REST route](/routes/) (and its permission check), [hook](/hooks/) action, filter and cron, [dynamic block](/dynamic-blocks/) render, and its own boot. For each one it counts the calls, the time, the time minus the code it triggers itself, and its own SQL queries. Nothing is sent anywhere, unless you [connect the site to the console](/wordpress-plugin/connect-console/), which then gets [hourly sums of the errors and performance](/wordpress-plugin/connect-console/#errors-and-performance-every-hour).

It times the code Loopress runs, not every PHP function: it tells you which route or hook is slow, not which line. For that, use a PHP profiler such as [SPX](https://github.com/NoiseByNorthwest/php-spx) or [Xdebug](https://xdebug.org/docs/profiler).

- **REST responses** carry a `Server-Timing` header for administrators (users who can `manage_options`). Your browser's developer tools show it under **Network → Timing**, with the 10 costliest pieces of code. A route called without a nonce runs as a visitor, so it has no header: use the log below. [`lps measure`](/cli/measure/) reads it from the terminal.
- **A log line per request worth a look** (Loopress Full only), for every kind of web request (REST, pages, `admin-ajax.php`, WP-Cron; WP-CLI commands are not logged). **On by default**, in files on your own server. The files are never sent: a site [connected to the console](/wordpress-plugin/connect-console/) sends only hourly sums of their errors and performance.

A request gets a line when it is **slow** (500 ms or more by default), **failed** (status 500 or more), hit an **error** (see [Errors](#errors)), or **sampled**: a random share of all requests, slow or not, to show the whole traffic and what a typical request costs.

### Reduce it or turn it off

Under **Settings → Request profiling** (on a multisite, network administrators only, and each site has its own settings):

- **Log requests slower than**: 500 ms, 1 s, 2 s, or **Off**. Off stops everything, failed and sampled requests included. The existing logs stay, and the **Performance** tab still shows them.
- **Sampled requests**: **Automatic** by default, also in the gear of the traffic section in the **Performance** tab. It starts with every request. Each time the sample file is full, the share is set again so that a full file lasts about a day, between 1% and 100%: a busy site logs fewer requests, and more again when its traffic drops. You can also choose a fixed share, or turn the sample off.

To set the threshold in code instead, for one environment or a whole multisite, add this to `wp-config.php`. It wins over the setting, which is then locked:

```php
define( 'LOOPRESS_PROFILE', 200 ); // log requests slower than 200 ms, 0 logs every request, false turns profiling off
```

The value is a number of milliseconds, 0 or more. Anything else turns profiling off: `false`, `true` (it names no threshold), a negative number or a word.

### What is written, and where

Slow and failed requests, and those with an error, go to `wp-content/loopress/logs/profile.php`, sampled ones to `profile-sample.php` (a request that is both is in both), so the sample never pushes the slow ones out. Nothing goes to the database: profiling matters most when the database is the bottleneck. Each file starts with `<?php exit; ?>`, so opening it in a browser shows nothing, and is capped: past about 5 MB it becomes `profile.1.php` (or `profile-sample.1.php`) and a new one starts, so all four take about 20 MB at most. If PHP can't rename a full file, it stops writing to it. Requests running at the same time write whole lines, never mixed. Uninstalling the plugin deletes the files and the settings.

The first line only protects the files where the server runs PHP. If yours serves `.php` files under `wp-content` as plain text, anyone can read these logs (URLs, routes, timings). Open `https://example.com/wp-content/loopress/logs/profile-sample.php`: the page must be empty or refused. If you see the log, deny the folder. The **Performance** and **Logs** tabs still work.

```nginx
# nginx
location ^~ /wp-content/loopress/logs/ { deny all; }
```

```apache
# Apache: wp-content/loopress/logs/.htaccess
Require all denied
```

The files are [JSON Lines](https://jsonlines.org/): one JSON object per request, after the guard line. `tail -n +2 profile.php | jq` reads it as is. Each line says why it was written (`reasons`), then the costliest code first (`code`):

```json
{"time":"2026-12-22T20:33:02Z","reasons":["slow"],"kind":"rest","method":"GET","uri":"/wp-json/loopress-api/v1/catalog","route":"/loopress-api/v1/catalog","ms":60.1,"queries":118,"status":200,"memoryMb":11.2,"http":{"calls":1,"ms":3.7,"hosts":[{"host":"api.example.com","calls":1,"ms":3.7}]},"sql":[{"query":"SELECT * FROM wp_postmeta WHERE post_id IN (?)","count":44,"ms":7.2,"caller":"Catalog->get > get_post_meta > update_meta_cache"}],"code":[{"label":"route Catalog::get","calls":1,"totalMs":16.4,"selfMs":16.4,"selfQueries":93},{"label":"loopress boot","calls":1,"totalMs":3.6,"selfMs":3.6,"selfQueries":0}],"dbMs":9.8}
```

`route` is the REST route as registered, so `/items/12` and `/items/13` count as one endpoint. `selfMs` and `selfQueries` leave out the code a piece of code triggers itself. `interrupted` marks code that never returned: it called `exit` (normal for a route that streams a file), ran out of time or memory, or hit a fatal error.

`kind` is `rest`, `page`, `ajax` (with the `action` of `admin-ajax.php`) or `cron`. `sampleRate` is only on sampled lines, `dbMs` only in debug mode, when every query was timed (Query Monitor drops the timings of visitors). `sql` lists up to five queries that ran more than once in the request, with every value replaced by `?`, so no email or token is written. `http.hosts` says which servers were called, never the full URL. The query string of `uri` is dropped: it can carry search terms or tokens. Its path is written as is: a route that takes a token or an email in its path (`/items/<token>`) writes it to the log, so prefer a query string or the request body for those.

Besides time and SQL queries, a line has the response status, the peak memory and the outgoing HTTP calls (count and total time): a slow external API shows there, not in the queries. The request's total minus the Loopress lines is the time spent outside the code Loopress times: WordPress, the theme and the other plugins. What WordPress or a plugin does when your route calls it counts in your route. Time spent before PHP starts, such as waiting for a free PHP worker on a busy server, is not in the log.

### Errors

A hook or a block that throws is caught by Loopress and the page still answers 200, so nothing looks broken from the outside. Such a request gets a line too, with `exception` in its `reasons`, and `errors` says what was thrown and where to look:

```json
"errors":[{"type":"TypeError","file":"api/catalog.php","line":42,"label":"route Catalog::get","count":1}]
```

- `type` is the class of the exception, or `Fatal error` and the like when PHP stopped without one. The message is never written, it can hold an email or a token: read it in the PHP log or with `lps hook list`.
- `file` is relative to `wp-content/loopress/` and `line` is the line in your repository, without the guard a push adds. When the error is thrown outside your code, they point to the line of your code that led to it. When none did, `file` only says whose code it is (`wordpress`, `plugin <slug>`, `theme <slug>`, `vendor <package>` or `other`) and there is no `line`.
- `label` is the code that was running, `load <file>` for a file that did not load.
- `count` is how many times it happened in that request. A line lists five errors at most.

A request logged only for its error is written at most once a minute per file, so a hook that throws on every request does not push the slow requests out of the log. A file that does not load fails on every request: it is listed on the lines written for another reason, and never adds one. Loopress sees the errors of the code it runs, and of the rest of the site only the fatal ones.

### Debug mode

Counting queries is always on; timing them is not, because it slows every request a little. Turn on **Debug mode** in the **Performance** tab to do it for 15 minutes, for every request on the site. It turns itself off. Meanwhile each line lists the five costliest queries instead of the repeated ones, with their time (`ms`) and the code that ran them (`caller`), often enough to recognise a plugin. The few queries WordPress runs before Loopress loads are counted but not timed.

Debug mode is WordPress's own `SAVEQUERIES`. If `wp-config.php` or another plugin such as Query Monitor already defines it, the toggle is locked and says so.

### Reading the log

The **Performance** tab sums the lines up: slow and failed requests per endpoint and per piece of code, and the sampled traffic per endpoint (share of all SQL queries, estimated requests, median time), with the period the counts cover. Its **Errors** table lists each error with its file and line, the code it ran in, when it was last seen and how many times at least, since repeats are limited. Pages served from a cache never reach PHP, so they are not counted. `admin-ajax.php` requests are grouped by their action. The plugin's own requests (`/loopress/` routes, such as the tab refreshing itself) are hidden unless you turn off **Hide Loopress requests**: your site's routes under `loopress-api/` always show.

### What is removed from the logs

PHP's log can hold passwords, tokens and personal data. Before any line leaves the site, the plugin replaces each of these with a placeholder that names it, such as `[redacted: stripe-access-token]`:

- the site's own secrets: the database password, the keys and salts of `wp-config.php` and the [site token](/wordpress-plugin/connect-console/), when they are 8 characters or longer
- tokens and keys in a known format (Stripe, GitHub, AWS, private keys and more)
- `Authorization` headers, JWTs, the password in a URL, WordPress password hashes, and the value after a name such as `password`, `token`, `secret`, `api_key` or `nonce`
- the quoted arguments of a stack trace, and the values in the query of a database error
- email and IP addresses

Known secrets, emails and IP addresses are removed, **other personal data can remain**: a name, a postal address, or a secret of an unknown format in a sentence. Read what you share. A line that could not be checked is replaced by `[line removed: could not be checked]`.

The site's own secrets are matched by their value: a database password that is also an ordinary word is replaced wherever that word appears. There is no option to get the raw lines, the log file on the server is unchanged.
