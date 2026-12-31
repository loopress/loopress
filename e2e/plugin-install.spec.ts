import type {APIRequestContext} from '@playwright/test'

import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test, type WpCredentials} from './helpers/environment.js'
import {restDelete, restGet, restPut} from './helpers/rest.js'

// The one spec that lets `lps plugin push` and `lps plugin rollback` run Composer on the server for
// real: plugin-manifest.spec.ts stops at the guards and --dry-run. It writes the site's Composer
// state, which composer-sync.spec.ts's first test needs untouched; that file sorts before this one,
// so it runs first whenever the two land in the same shard (see playwright.config.ts: one worker,
// files in order). Keep this file name after "composer-sync".
//
// classic-editor and classic-widgets are pinned inactive: installed, they change nothing the other
// specs see.

const PLUGIN = 'classic-editor'
const SECOND = 'classic-widgets'
const COMPOSER_TIMEOUT_MS = 180_000

type WpPlugin = {plugin: string; status: string}

async function installed(request: APIRequestContext, wp: WpCredentials, slug = PLUGIN): Promise<undefined | WpPlugin> {
  const response = await restGet(request, wp, 'wp/v2/plugins')
  expect(response.ok()).toBe(true)
  return ((await response.json()) as WpPlugin[]).find((plugin) => plugin.plugin.startsWith(`${slug}/`))
}

function setPlugins(projectDir: string, plugins: Record<string, unknown>): void {
  const file = join(projectDir, 'loopress.json')
  const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  writeFileSync(file, JSON.stringify({...config, plugins}, null, 2))
}

// A test that failed before its rollback leaves the plugins on the shared site: take them off
// through WordPress itself, so the next run starts from a site that does not have them.
async function remove(request: APIRequestContext, wp: WpCredentials): Promise<void> {
  for (const slug of [PLUGIN, SECOND]) {
    const plugin = await installed(request, wp, slug)
    if (!plugin) continue
    if (plugin.status !== 'inactive') await restPut(request, wp, `wp/v2/plugins/${plugin.plugin}`, {status: 'inactive'})
    await restDelete(request, wp, `wp/v2/plugins/${plugin.plugin}`)
  }
}

test.beforeEach(async ({request, wp}) => {
  await remove(request, wp)
})

test.afterEach(async ({request, wp}) => {
  await remove(request, wp)
})

test('plugin push installs a pinned WordPress.org plugin, and plugin rollback uninstalls it', async ({projectDir, request, runCli, wp}) => {
  test.setTimeout(2 * COMPOSER_TIMEOUT_MS + 30_000)
  setPlugins(projectDir, {[PLUGIN]: {active: false, version: '1.6.7'}})

  const push = await runCli(['plugin', 'push', '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(push.exitCode, output(push)).toBe(0)
  expect(await installed(request, wp), output(push)).toMatchObject({status: 'inactive'})

  const status = await runCli(['plugin', 'status'])
  expect(status.exitCode, output(status)).toBe(0)

  // Nothing left to install: the plugins step counts as in sync for the whole `lps push`.
  const again = await runCli(['push', '--only', 'plugin', '--yes'])
  expect(again.exitCode, output(again)).toBe(0)
  expect(again.stdout).toContain('Nothing to push, everything is in sync.')

  const rollback = await runCli(['plugin', 'rollback', '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(rollback.stdout).toContain('Rolled back')
  expect(await installed(request, wp), output(rollback)).toBeUndefined()
})

test('with two pinned plugins, plugin push removes one and plugin rollback brings it back, the other stays', async ({projectDir, request, runCli, wp}) => {
  test.setTimeout(4 * COMPOSER_TIMEOUT_MS + 30_000)
  const both = {[PLUGIN]: {active: false, version: '1.6.7'}, [SECOND]: {active: false, version: '0.3'}}
  setPlugins(projectDir, both)

  const push = await runCli(['plugin', 'push', '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(push.exitCode, output(push)).toBe(0)
  expect(await installed(request, wp, SECOND), output(push)).toMatchObject({status: 'inactive'})

  // Dropping a pinned plugin from loopress.json uninstalls it on the next push, files included.
  setPlugins(projectDir, {[PLUGIN]: both[PLUGIN]})

  // The dry run, which the MCP server shows before it confirms with --yes, names what goes, from
  // `lps plugin push` and from the plugins step of `lps push`.
  const notice = `This push uninstalls the plugin ${SECOND} from the site.`
  const preview = await runCli(['plugin', 'push', '--dry-run', '--yes', '--json'])
  expect(preview.exitCode, output(preview)).toBe(0)
  expect(JSON.parse(preview.stdout)).toMatchObject({removed: [SECOND], warnings: [notice]})
  const bulk = await runCli(['push', '--only', 'plugin', '--dry-run', '--yes', '--json'])
  expect(bulk.exitCode, output(bulk)).toBe(0)
  expect((JSON.parse(bulk.stdout) as {warnings: string[]}).warnings).toContain(`plugins: ${notice}`)

  const removal = await runCli(['plugin', 'push', '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(removal.exitCode, output(removal)).toBe(0)
  expect(await installed(request, wp, SECOND), output(removal)).toBeUndefined()
  expect(await installed(request, wp), output(removal)).toMatchObject({status: 'inactive'})

  // The rollback undoes that push only: the removed plugin is back, the kept one never moved.
  const rollback = await runCli(['plugin', 'rollback', '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(await installed(request, wp, SECOND), output(rollback)).toMatchObject({status: 'inactive'})
  expect(await installed(request, wp), output(rollback)).toMatchObject({status: 'inactive'})

  // Back to the snapshot taken before the first push uninstalls both, and leaves the site's
  // composer.lock empty for the specs after this one (afterEach deletes folders, not lock entries).
  const list = await runCli(['plugin', 'rollback', '--list', '--json'])
  expect(list.exitCode, output(list)).toBe(0)
  const {snapshots} = JSON.parse(list.stdout) as {snapshots: Array<{id: string}>}
  const first = snapshots.at(-1)
  expect(first, list.stdout).toBeDefined()
  const clear = await runCli(['plugin', 'rollback', '--to', String(first?.id), '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(clear.exitCode, output(clear)).toBe(0)
  expect(await installed(request, wp, SECOND), output(clear)).toBeUndefined()
  expect(await installed(request, wp), output(clear)).toBeUndefined()
})
