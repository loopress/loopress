---
title: lps status
description: Show which project and environment commands target, and the WordPress and PHP versions an environment runs.
---

`lps status` prints the project and environment the other commands will target, with the directories the CLI keeps its config and data in.

```bash
lps status
lps status --env production
```

## The site's versions

With `--env`, the command also asks the site which WordPress and PHP versions it runs and prints their minor versions:

```
Runtime:  WordPress 6.6, PHP 8.1
```

`--json` adds them as `wordpress` and `php`. A site that can't answer (no credentials, unreachable, a Loopress plugin too old to report them) costs one `Runtime: unknown (...)` line, never a failure.

## Recording production's versions

[`lps pull`](/workflow/#lps-pull) of an environment of type `production` writes the same two values to [`loopress.json`](/loopress-json/#runtime) as `runtime`, so they are committed with the rest of the project. Other environment types never write it, and a plugin too old to report the versions leaves it as is, with one line saying so.
