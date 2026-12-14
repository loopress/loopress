---
title: GitLab CI
description: Use the Loopress GitLab CI template to bootstrap WordPress in your pipeline.
---

Reference the template via remote include. Do not copy the file: reference it so you always get the latest version.

```yaml
include:
  - remote: 'https://raw.githubusercontent.com/loopress/setup-ci/main/gitlab/template.yml'

test:
  extends: .loopress-test

deploy:
  extends: .loopress-deploy
  variables:
    LOOPRESS_ENV: "production"
```

## Variables

| Variable | Description | Default |
|---|---|---|
| `LOOPRESS_WP_VERSION` | WordPress version. Falls back to `runtime.wordpress` in `loopress.json`, then `latest` | |
| `LOOPRESS_PHP_VERSION` | PHP version. Falls back to `runtime.php` in `loopress.json`, then the image's PHP | |
| `LOOPRESS_WP_PORT` | WordPress port | `8080` |
| `LOOPRESS_ENV` | Environment name for deploy jobs (`--env`) | `staging` |
| `LOOPRESS_CONFIG` | File-type CI/CD variable, required by deploy jobs: the output of `lps project export --env <name>` (see below) | |
| `LOOPRESS_INSTALL_CLI` | Set to `false` to skip `npm install -g @loopress/cli` when the CLI is already in the image | `true` |
| `LOOPRESS_ACCOUNT_TOKEN` | Optional Loopress account token (`LOOPRESS_TOKEN` still works, deprecated) | |

The template also takes a `version` input: the Git ref of `loopress/setup-ci` the job downloads its compose file and scripts from. It defaults to `main`; pin it to a tag or a commit to freeze them:

```yaml
include:
  - remote: 'https://raw.githubusercontent.com/loopress/setup-ci/main/gitlab/template.yml'
    inputs:
      version: main
```

## Matching production's versions

When `LOOPRESS_WP_VERSION` or `LOOPRESS_PHP_VERSION` is not set, the template reads `runtime` from `loopress.json` (written by `lps pull` of a `production` environment, for example `"runtime": {"wordpress": "6.6", "php": "8.1"}`) and boots the image `wordpress:6.6-php8.1`. Each variable wins over `runtime` for its own value. With neither, `latest` is booted, as before. If the resulting image tag does not exist, the job fails and names the tag: set the variables or fix `runtime`.

## Available templates

`.loopress-test` boots WordPress and runs `lps push`. Triggers on branches and merge requests.

`.loopress-deploy` deploys to a real site: it restores `LOOPRESS_CONFIG`, runs `lps push --env "$LOOPRESS_ENV" --yes`, then `lps diff --env "$LOOPRESS_ENV"` to verify the result. No account token is required; set `LOOPRESS_ACCOUNT_TOKEN` in your project CI settings only for the optional cloud features.

## Storing the credentials

`LOOPRESS_CONFIG` holds one environment's credentials only. Create it from your machine with the `glab` CLI, as a File-type variable:

```bash
cfg=$(lps project export --env production) && glab variable set LOOPRESS_CONFIG "$cfg" --type file --protected
```

The variable is protected, so only jobs on protected branches and tags receive it: run the deploy jobs on a protected ref, never on a test branch. To refresh it after a rotation, use `glab variable update LOOPRESS_CONFIG "$cfg" --type file` (`set` only creates).

The application password is rotated every 90 days on your machine, which revokes the stored copy: see [Refreshing the secret](/ci/#refreshing-the-secret).

## Restoring between groups of tests

A GitLab job is a single isolated container, so restoring between groups of tests happens as an extra step in the same job's `script:`, not a separate job. `.loopress-bootstrap` already downloads the restore script alongside the other setup scripts, call it directly between groups:

```yaml
test:
  extends: .loopress-bootstrap
  script:
    - npx playwright test tests/e2e/happy-path.spec.ts
    - /tmp/loopress-restore.sh
    - npx playwright test tests/e2e/conflicts.spec.ts
```
