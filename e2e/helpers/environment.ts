import {test as base} from '@playwright/test'
import {RequestUtils} from '@wordpress/e2e-test-utils-playwright'
import {execFile} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

import {loginToWpAdmin} from './wp-admin.js'

const execFileAsync = promisify(execFile)

export const CLI_ENTRY = fileURLToPath(new URL('../../cli/bin/run.js', import.meta.url))

export interface WpCredentials {
  /** Real wp-admin account password. Only used to drive the browser login form; never sent over the REST API. */
  adminPassword: string
  appPassword: string
  url: string
  username: string
}

export interface CliResult {
  exitCode: number
  stderr: string
  stdout: string
}

function readWpCredentials(): WpCredentials {
  const url = process.env.WP_URL
  const username = process.env.WP_USERNAME
  const appPassword = process.env.WP_APP_PASSWORD
  const adminPassword = process.env.WP_ADMIN_PASSWORD

  if (!url || !username || !appPassword || !adminPassword) {
    throw new Error(
      'Missing WP_URL / WP_USERNAME / WP_APP_PASSWORD / WP_ADMIN_PASSWORD environment variables. ' +
        'These e2e tests need a real, disposable WordPress instance to run against, see e2e/README.md.',
    )
  }

  return {adminPassword, appPassword, url, username}
}

interface TestFixtures {
  homeDir: string
  projectDir: string
  // A call may last as long as its test (test.setTimeout() raises both). `timeoutMs` only to stop
  // one earlier.
  runCli(args: string[], env?: Record<string, string>, options?: {timeoutMs?: number}): Promise<CliResult>
}

interface WorkerFixtures {
  requestUtils: RequestUtils
  wp: WpCredentials
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  // Every test's `page` starts logged into wp-admin: without this, each spec would have to
  // remember to call `loginToWpAdmin` itself, and a forgotten call fails as a slow, confusing
  // "element not found" (silently redirected to wp-login.php) rather than an obvious error.
  page: async ({page, wp}, use) => {
    await loginToWpAdmin(page, wp)
    await use(page)
  },

  homeDir: async ({}, use) => {
    await use(mkdtempSync(join(tmpdir(), 'lps-e2e-home-')))
  },

  projectDir: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-e2e-project-'))
    writeFileSync(join(dir, 'loopress.json'), `${JSON.stringify({rootDir: '.', snippetDir: 'snippets'}, null, 2)}\n`)
    await use(dir)
  },

  runCli: async ({homeDir, projectDir, wp}, use) => {
    // Seeds an isolated config.json under the fake home directory, at the same path oclif's
    // `init` hook (src/hooks/init.ts) points the CLI at: $XDG_CONFIG_HOME/loopress, or
    // <HOME>/.config/loopress when that's unset, so every CLI invocation in this test targets
    // the e2e WordPress instance without ever touching a developer's real global Loopress
    // config (mirrors the isolation `test/setup.ts` uses for the unit suite, but for a real
    // child process rather than an in-process mock).
    const configDir = join(homeDir, '.config', 'loopress')
    mkdirSync(configDir, {recursive: true})
    const addedAt = new Date().toISOString()
    writeFileSync(
      join(configDir, 'config.json'),
      JSON.stringify({
        currentProject: {id: 'e2e'},
        projects: {
          e2e: {
            addedAt,
            environments: {
              local: {addedAt, appPassword: `${wp.username}:${wp.appPassword}`, name: 'local', type: 'local', url: wp.url},
            },
            name: 'e2e',
          },
        },
        telemetry: {disabled: true},
      }),
    )

    await use(async (rawArgs: string[], env: Record<string, string> = {}, options: {timeoutMs?: number} = {}) => {
      // The project dir is not a Git repository, and outside Git a pull refuses to change or
      // delete an existing file without --overwrite (nothing could bring it back). Specs repeat
      // pulls over their own files, so the helper passes it, except once a spec has run `git init`
      // in the project, where the real guard is the thing under test.
      const args = rawArgs.includes('pull') && !rawArgs.includes('--overwrite') && !existsSync(join(projectDir, '.git')) ? [...rawArgs, '--overwrite'] : rawArgs
      try {
        const {stderr, stdout} = await execFileAsync(process.execPath, [CLI_ENTRY, ...args], {
          cwd: projectDir,
          // Clearing XDG_CONFIG_HOME/XDG_DATA_HOME is required, not just belt-and-suspenders:
          // oclif's dir resolution checks them before falling back to HOME, so on a machine
          // that has either set, the CLI would silently miss the config.json seeded above and
          // read/write the developer's real global Loopress config instead.
          env: {...process.env, ...env, HOME: homeDir, XDG_CONFIG_HOME: undefined, XDG_DATA_HOME: undefined},
          // The running test's own timeout, never a fixed one: stopping the CLI does not stop the
          // Composer it started on the server, which keeps its lock, and every later Composer
          // call of the shard is then refused (409).
          timeout: options.timeoutMs ?? test.info().timeout,
        })
        return {exitCode: 0, stderr, stdout}
      } catch (error) {
        const err = error as {code?: number; killed?: boolean; stderr?: string; stdout?: string}
        // Not an exit code: a spec that expects a refusal must not pass on a CLI that hangs.
        if (err.killed) throw new Error(`lps ${args.join(' ')} was stopped before it ended.\n${err.stdout ?? ''}${err.stderr ?? ''}`, {cause: error})
        return {exitCode: err.code ?? 1, stderr: err.stderr ?? '', stdout: err.stdout ?? ''}
      }
    })
  },

  // Test-infrastructure only (plugin activation toggles between describe blocks), never used
  // for the REST assertions those tests actually make: RequestUtils authenticates via a
  // WP nonce/cookie session (its own username+password login), not the Basic-Auth/app-password
  // path every other REST call in this suite exercises, the one the CLI's WpClient actually
  // uses in production. Mixing the two for an assertion would test a different auth mechanism
  // than what ships.
  requestUtils: [
    async ({wp}, use) => {
      await use(await RequestUtils.setup({baseURL: wp.url, user: {password: wp.adminPassword, username: wp.username}}))
    },
    {scope: 'worker'},
  ],

  wp: [
    async ({}, use) => {
      await use(readWpCredentials())
    },
    {scope: 'worker'},
  ],
})

// oclif hard-wraps error output to a fixed column width, so a long message can be split
// across lines mid-sentence. Collapse it back to single-spaced text before substring checks.
export function unwrap(text: string): string {
  return text.replaceAll(/\s+/g, ' ')
}

// Everything a command printed, as one line: Listr's non-TTY renderer and oclif's warn()/error()
// split messages across stdout and stderr, and oclif prefixes each wrapped error line with " › ".
export function output(result: CliResult): string {
  // eslint-disable-next-line no-control-regex -- ANSI color codes, which oclif wraps around the marker
  const plain = (result.stdout + result.stderr).replaceAll(/\u001B\[[\d;]*m/g, '')
  return unwrap(plain.replaceAll('›', ' '))
}

export {expect} from '@playwright/test'
