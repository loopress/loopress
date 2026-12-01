---
title: GitHub Actions
description: Use the loopress/setup-ci action to bootstrap WordPress in your GitHub Actions workflow.
---

Add the `loopress/setup-ci` action to your workflow. It starts a full WordPress stack and installs the CLI in one step.

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: loopress/setup-ci@main
  - run: lps push
```

## Inputs

| Input | Description | Default |
|---|---|---|
| `wp-version` | WordPress version, for example `6.6`. Falls back to `runtime.wordpress` in `loopress.json`, then `latest` | |
| `php-version` | PHP version, for example `8.1`. Falls back to `runtime.php` in `loopress.json`, then the image's PHP | |
| `site-id` | Loopress site ID | `ci` |
| `port` | WordPress port on the runner | `8080` |
| `token` | Optional Loopress cloud token (not needed to push) | |

## Outputs

| Output | Description |
|---|---|
| `wp-url` | WordPress URL (`http://localhost:<port>`) |

## Matching production's versions

When `wp-version` or `php-version` is not set, the action reads `runtime` from `loopress.json` (written by `lps pull` of a `production` environment, for example `"runtime": {"wordpress": "6.6", "php": "8.1"}`) and boots the image `wordpress:6.6-php8.1`. Each input wins over `runtime` for its own value. With neither, `latest` is booted, as before. If the resulting image tag does not exist, the job fails and names the tag: set the inputs or fix `runtime`.

## Full example

```yaml
steps:
  - uses: actions/checkout@v4

  - uses: loopress/setup-ci@main
    with:
      wp-version: "6.5"
      port: "9090"
      token: ${{ secrets.LOOPRESS_TOKEN }}

  - run: lps push
```

## Restoring between groups of tests

`loopress/setup-ci` takes a snapshot of the database as its last setup step. If your e2e suite runs several independent groups of tests and respawning the whole Docker stack between them is too slow, call `loopress/setup-ci/restore` to reset WordPress back to that clean snapshot instead. It's a separate action so it never re-triggers the boot/install steps, it's always something you call explicitly:

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: loopress/setup-ci@main

  - name: Happy path tests
    run: npx playwright test tests/e2e/happy-path.spec.ts

  - uses: loopress/setup-ci/restore@main

  - name: Conflict tests
    run: npx playwright test tests/e2e/conflicts.spec.ts
```

The snapshot path defaults to `/tmp/loopress-snapshot-clean.sql` and doesn't need configuring for most cases. To override it, set `LOOPRESS_SNAPSHOT_PATH` in the job or step `env:` around both the setup and restore steps.

## Test and deploy workflow

A common pattern is to test on every branch push and deploy only from `main`:

```yaml
name: Loopress

on:
  push:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: loopress/setup-ci@main
      - run: lps push

  deploy:
    runs-on: ubuntu-latest
    needs: test
    if: github.ref == 'refs/heads/main'
    steps:
      - uses: actions/checkout@v4
      - uses: loopress/setup-ci/deploy@main
        with:
          env: production
          config: ${{ secrets.LOOPRESS_CONFIG }}
          # Optional: only for the cloud features (deployment record)
          token: ${{ secrets.LOOPRESS_TOKEN }}
```

Store the secret with `cfg=$(lps project export --env production) && gh secret set LOOPRESS_CONFIG --body "$cfg"`; see [Refreshing the secret](/ci/#refreshing-the-secret) for the 90-day rotation.

## Guard against wp-admin edits before a deploy

`lps push` overwrites what was changed on the site outside the repository. `lps push` already checks outside changes against the site's snapshot. The setup-ci drift guard adds a comparison of the site with the previous commit, which the push's own check does not make. This workflow runs it before the push. It fails the deploy when it would overwrite an edit made in wp-admin, and names the resources.

```yaml
name: Deploy

on:
  push:
    branches: [main]

concurrency:
  group: loopress-production
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: loopress/setup-ci/deploy@main
        with:
          env: production
          config: ${{ secrets.LOOPRESS_CONFIG }}
```

The `loopress/setup-ci/deploy` action installs the CLI (`cli-version` pins it, default `latest`), restores the credentials from `config`, runs the guard, pushes with `--yes`, then verifies with `lps diff --json`. The job is the confirmation, so put it behind a GitHub `environment` with required reviewers: a person approves every production deploy.

How it works:

- The guard compares against the previous commit, `github.event.before`. The action fetches it itself when the checkout is shallow, so the default `actions/checkout` is enough.
- The guard runs `lps diff --env production --json` twice: in a temporary `git worktree` of the previous commit, and in the checkout being deployed. It needs `jq`, which GitHub-hosted runners include.
- It blocks only on resources present in both reports. Those differ from the previous commit (so the site was edited outside the repository) and from the commit being deployed (so the push would overwrite the edit). Run `lps pull --env production`, commit the result and deploy again. `lps pull` does not cover static pages (they have no `pull`): for a blocked page, copy the wp-admin edit into the page's file by hand, commit and deploy again.
- A comparison that exits `2` (a resource could not be compared) only warns.
- With no previous commit (first push, new branch) or one that cannot be fetched, the guard is skipped with a warning.
- `lps diff --env production --json` after the push verifies that the site now matches the repository.
- `concurrency` keeps two runs from deploying to the same environment at once.

### Why two diffs

Comparing the site with the previous commit alone would refuse the very commit that pulls a wp-admin edit into the repository: the site still differs from the previous commit, but the deployed files now contain the edit, so nothing would be overwritten. Requiring the id in both reports lets that commit through.

### Limit

The guard assumes the previous commit was deployed. After a failed or skipped deploy, the site legitimately differs from it and the guard can raise a false alarm. The opposite can happen too: a production resource that already matches the previous commit is absent from the baseline diff, so the guard can let a push overwrite an edit made on the site. Deploy the previous commit before relying on the guard. Pass `skip-drift-guard: true` to the action to skip it for one run, then remove it.

## Staging then production from the same commit

To ship one reviewed commit to staging, then to production after approval, deploy the same commit twice, one job per environment. Do not use [`lps promote`](/workflow/#lps-promote) here: it pulls the source environment first, so it pushes what staging holds at that moment, not what was committed and reviewed.

Export one secret per environment, each holding that environment's `config.json`. Run `lps project export --env <name>` for each one and store the output as its own secret, for example `LOOPRESS_CONFIG_STAGING` and `LOOPRESS_CONFIG_PRODUCTION` (same command as in [Test and deploy workflow](#test-and-deploy-workflow), once per environment).

Then chain the two jobs. `production` waits for `staging` with `needs`, and sits behind a GitHub `environment` with required reviewers, so a person approves before anything reaches production. Replace or disable any other workflow that deploys to production on pushes to `main` (such as the one above), or put every such job behind the same approval gate: otherwise it deploys without waiting:

```yaml
name: Deploy

on:
  push:
    branches: [main]

concurrency:
  group: loopress-deploy
  cancel-in-progress: false

jobs:
  staging:
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - uses: actions/checkout@v4
      - uses: loopress/setup-ci/deploy@main
        with:
          env: staging
          config: ${{ secrets.LOOPRESS_CONFIG_STAGING }}

  production:
    runs-on: ubuntu-latest
    needs: staging
    environment: production # add required reviewers in the repository settings
    steps:
      - uses: actions/checkout@v4
      - uses: loopress/setup-ci/deploy@main
        with:
          env: production
          config: ${{ secrets.LOOPRESS_CONFIG_PRODUCTION }}
```

Both jobs deploy from the same commit. The resulting site state can still differ, since environment exclusions can hold resources back and a push leaves existing resources in place. Each job only carries its own environment's credentials. The inputs of `loopress/setup-ci/deploy` (`env`, `config`, `token`, `cli-version`, `skip-drift-guard`) are the ones used above.

Use `lps promote` when you built a state on staging by hand and want to copy it to production from your machine. It does not fit CI.

## Preview what a pull request will change

On a pull request, `lps diff` previews tracked resource changes on an environment, so a reviewer sees more than file diffs. The preview excludes plugins declared in `loopress.json`; see [Drift detection](/ci/drift-detection/#preview-a-pull-request). The job needs no secret beyond `LOOPRESS_CONFIG`, and it does not post a comment: the summary is in the job log.

```yaml
name: Preview

on:
  pull_request:

jobs:
  preview:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm install -g @loopress/cli
      - name: Restore site credentials
        env:
          LOOPRESS_CONFIG: ${{ secrets.LOOPRESS_CONFIG }}
        run: |
          mkdir -p ~/.config/loopress
          printf '%s' "$LOOPRESS_CONFIG" > ~/.config/loopress/config.json
      - name: Summarize the changes against production
        run: lps diff --env production --json || true
```

The command exits non-zero when there is a difference, hence `|| true`: the preview informs, it does not block.
