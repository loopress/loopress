---
title: Connect a site to the console
description: Paste a site token in Loopress Full so the site reports its WordPress, PHP and plugin versions, pending updates, Site Health, errors and performance to the console.
---

Without a connection, the [console](/account/) only knows what the CLI sends when someone runs a command against a site, and only what `loopress.json` says. Once connected, Loopress Full reports the site's real state twice a day: versions, installed plugins, pending updates, Site Health and which pushed resources changed since their last push. With [profiling](/performance-and-logs/#request-profiling) on, it also reports its errors and performance every hour.

The data flows out of the site: Loopress never holds a WordPress credential and never calls into your site. This is a Loopress Full feature, Loopress Light never sends anything.

## Connect

1. In the console, open the environment's menu and choose **Connect site**. Copy the token: it starts with `lps_site_` and is shown only once.
2. In wp-admin, go to **Loopress → Settings → Console**, paste the token in **Site token** and click **Connect**.

Connecting sends a first report right away and shows the result:

- **Connected**: the token is saved, the site then reports twice a day.
- **Invalid token**: it was revoked or rotated in the console. Nothing is saved.
- **This token belongs to `<url>`**: the token was generated for another environment. Nothing is saved: generate a token for this environment instead.
- **Could not be reached**: the token is saved anyway, the next report retries. It also shows when the report is larger than 256 KiB, in which case nothing is sent until the reported data shrinks (fewer installed plugins, for instance).

One token per environment. It can only send reports for its own environment, and the console rejects a report whose site URL differs from the environment's URL. A staging site cloned from the production database copies the token: its reports are rejected instead of landing on production, and its **Console** setting warns that the token was connected from another URL. Generate a token for the staging environment and paste it there.

Reports are sent by WP-cron, which by default runs only when the site gets traffic. A site with no visitors reports late unless a system scheduler triggers WP-cron, which is why the console shows the date of the last report. To report on schedule, run WP-cron from a system scheduler (`wp cron event run --due-now` from a crontab, or a request to `wp-cron.php`).

## What is sent

| Field | Content |
| --- | --- |
| `url` | The site URL (`home_url()`), checked against the environment's URL |
| `wordpress` | WordPress version |
| `php` | PHP version |
| `loopress` | Loopress Full version |
| `coreUpdate` | The newer WordPress version WordPress already knows about, or `null` |
| `theme` | The active theme's slug, version, and the newer version available, or `null` |
| `plugins` | Every installed plugin: slug (its directory, or the file name for a single-file plugin), version, active or not, and the newer version available, or `null`. 500 plugins at most |
| `siteHealth` | The good, recommended and critical counts of the last Site Health check, or `null` if it never ran |
| `pushes` | For each resource pushed with the CLI (`acf:push`, `menu:push`...): its command id, the date of its last push, and whether it changed since (`true`, `false`, or `null` when it cannot be told, as for options and theme styles). Never the fingerprint, the name of the user who pushed or of the Application Password. 50 resources at most |

Available updates come from what WordPress already stored after its own update checks, and Site Health counts from its own last run: the plugin never triggers an update check or runs the Site Health tests itself.

## Errors and performance, every hour

While profiling is on, the site also sends what its [profile logs](/performance-and-logs/#request-profiling) hold, summed by hour:

| Field | Content |
| --- | --- |
| `url` | The site URL |
| `pushes` | The dates of the last 50 pushes from the CLI, nothing else about them |
| `hours` | Each finished hour, even one without errors |
| `errors` | For each error: its type (such as `TypeError`), the file relative to `wp-content/loopress/` (or only which plugin, theme or package threw it), the line, the code that was running, how many times, and when it was first and last seen. 20 per hour at most |
| `thresholdMs` | The duration from which a request counts as slow |
| `endpoints` | For each endpoint: its kind (REST, ajax, page or cron), the request method, its name, how many sampled lines were read, the estimated numbers of requests and SQL queries, the requests by duration, and how many were slow or failed. 50 per hour at most, the rest summed as `other` |
| `code` | For each of your routes, hooks and blocks, on slow and failed requests only: its name, how many of those requests ran it, its own time and SQL queries, and how many times it never returned. 20 per hour at most, the rest summed as `other` |

An endpoint's name is the registered REST route (such as `/shop/v1/items/(?P<id>[^/]+)`) or the registered ajax action. A route or action that does not exist is counted as `unmatched`, so nothing a visitor typed leaves the site. Pages and cron have no name: pages are counted together by request method, cron as one row.

The first report covers the hour in which the site was connected. After a period without visits, the hours that waited are sent, up to 48 per run, for at most the last 30 days. A site connected on 2027.0.0 or an earlier version of the plugin sends, once after updating, the hours its logs still hold: again for those already sent, and for the first time for those not sent yet, including any from before it was connected, still for at most the last 30 days. Profiling pauses from before the connection are not recorded, so such an hour can be sent with nothing in it. Lines written before the performance data was added do not say whether their route or action exists, so they are counted as `unmatched`. The hourly report starts by itself, without pasting the token again: it is scheduled at the first visit to wp-admin or WP-cron run after an update from a version without it, and first runs an hour later.

The two profile logs rotate separately. An hour the slow and failed requests' log no longer holds in full is left out. One only the sampled requests' log no longer holds in full is sent without `endpoints`, as is every hour with sampling set to 0. While the site is connected, hours when profiling was off are never sent.

If the console cannot be reached, the next run sends the same hours. If it refuses them because of the token or the report (HTTP 400, 401 or 409), **Loopress → Settings → Console** shows why. After any other answer, the next run simply tries again. Nothing is sent from a multisite, whose logs hold every site of the network.

## What is never sent

Content, users, email addresses (including the admin email), options, plugin settings, requested URLs and paths, query strings, SQL (even its shape), outgoing hosts, error messages and log lines.

## Disconnect

Click **Disconnect** under **Loopress → Settings → Console**: the token is deleted from the site and both reports stop. **Reset all settings to default** also disconnects the site. Revoking the token from the console makes the console reject the reports, but the site keeps sending them until you disconnect it in WordPress.

Uninstalling Loopress Full deletes the token and the scheduled reports.

## Local development

Reports go to `https://api.loopress.dev`. To point a local site at another api, define the constant in `wp-config.php`:

```php
define('LOOPRESS_API_URL', 'http://localhost:3000');
```
