---
title: lps smoke
description: Request the home page and every Loopress page after a push, and fail on a 5xx, a WordPress critical error or a hook runtime error.
---

`lps smoke` checks that a site still answers after a change. It only sends read only `GET` requests, and it needs no Loopress account or token.

```bash
lps push && lps smoke
lps smoke --env staging
lps smoke --json
```

## What it checks

- The environment's home URL, and the `link` of every page Loopress manages (the ones [`lps page list`](/workflow/) shows).
- The hooks: the last runtime error each pushed hook recorded, the same data [`lps doctor`](/cli/doctor/) reads. The hooks are read after the pages, so a hook that throws while a page loads is caught.

A URL fails on a `5xx` answer, or on a WordPress "critical error" page (even when a cache in front turned it into a `200`). A `4xx` is not a failure: a draft page or a login wall answers `404` or `403` by design. Requests time out after 10 seconds, and a few run in parallel. Each one carries a unique `lps_smoke` query parameter, so that a page cache does not answer in place of the code you just pushed. When a firewall answers `403` to that parameter, the URL is requested again without it, and the line says the answer may come from a cache.

It prints one line per URL, then a summary, and exits `1` when anything failed. With `--json` it returns `checks` (`target`, `ok`, `status`, `message`), `ok`, `environment` and `url`.

## What it does not check

REST routes in `routes/` (they may need parameters or have side effects), what a page looks like, and anything that depends on real content. It is not run automatically against production: you choose the environment.
