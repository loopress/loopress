import type {APIRequestContext} from '@playwright/test'

import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test, type WpCredentials} from './helpers/environment.js'
import {restDelete, restGet, restPost, restPut} from './helpers/rest.js'

// `lps plugin push --force` taking over Elementor, installed outside Loopress and inactive, on a
// site where something else loads its Composer autoloader: the Hello Elementor theme requires
// elementor/vendor/autoload.php on every request, Elementor active or not. That loader maps the
// global Composer\InstalledVersions to a file inside the folder Composer replaces during the sync,
// and Composer loads the class after the swap: every takeover failed with a 500
// ("include(.../elementor/vendor/composer/../composer/InstalledVersions.php): Failed to open
// stream"). A hook stands in for the theme, so the shared site keeps its theme.
//
// It runs Composer on the site for real, which writes the site's Composer state that
// composer-sync.spec.ts's first test needs untouched: that file sorts before this one, so it runs
// first whenever the two land in the same shard (see playwright.config.ts: one worker, files in
// order). Keep this file name after "composer-sync". Elementor stays in the site's composer.lock
// after the test (afterEach deletes its folder): no spec after this one runs Composer.

const HOOK = 'e2e-elementor-autoload'
const PLUGIN = 'elementor'
const VERSION = '4.4.3'
const COMPOSER_TIMEOUT_MS = 180_000

type WpPlugin = {plugin: string; status: string; version: string}

async function installed(request: APIRequestContext, wp: WpCredentials): Promise<undefined | WpPlugin> {
  const response = await restGet(request, wp, 'wp/v2/plugins')
  expect(response.ok()).toBe(true)
  return ((await response.json()) as WpPlugin[]).find((plugin) => plugin.plugin.startsWith(`${PLUGIN}/`))
}

function setPlugins(projectDir: string, plugins: Record<string, unknown>): void {
  const file = join(projectDir, 'loopress.json')
  const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  writeFileSync(file, JSON.stringify({...config, plugins}, null, 2))
}

async function remove(request: APIRequestContext, wp: WpCredentials): Promise<void> {
  const plugin = await installed(request, wp)
  if (!plugin) return
  if (plugin.status !== 'inactive') await restPut(request, wp, `wp/v2/plugins/${plugin.plugin}`, {status: 'inactive'})
  await restDelete(request, wp, `wp/v2/plugins/${plugin.plugin}`)
}

test.beforeEach(async ({request, wp}) => {
  await remove(request, wp)
})

test.afterEach(async ({request, runCli, wp}) => {
  await runCli(['hook', 'rm', HOOK, '--yes'])
  await remove(request, wp)
})

test('plugin push --force takes over an inactive plugin whose Composer autoloader is loaded, on the first run', async ({projectDir, request, runCli, wp}) => {
  test.setTimeout(2 * COMPOSER_TIMEOUT_MS + 60_000)

  // Installed through WordPress, the way a client did it in wp-admin, and left inactive.
  const install = await restPost(request, wp, 'wp/v2/plugins', {slug: PLUGIN})
  expect(install.status(), await install.text()).toBe(201)

  mkdirSync(join(projectDir, 'hooks'), {recursive: true})
  writeFileSync(
    join(projectDir, 'hooks', `${HOOK}.php`),
    `<?php\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Action;\n\nfinal class E2eElementorAutoload\n{\n` +
      `    #[Action('init')]\n    public function load(): void\n    {\n` +
      `        $autoload = WP_PLUGIN_DIR . '/${PLUGIN}/vendor/autoload.php';\n` +
      `        if (file_exists($autoload)) {\n            require_once $autoload;\n        }\n    }\n}\n`,
  )
  const hook = await runCli(['hook', 'push', '--yes', '--overwrite'])
  expect(hook.exitCode, output(hook)).toBe(0)

  setPlugins(projectDir, {[PLUGIN]: {active: false, version: VERSION}})
  const push = await runCli(['plugin', 'push', '--force', '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(push.exitCode, output(push)).toBe(0)
  // The takeover path ran: on a retry the site's composer.lock already holds Elementor (afterEach
  // deletes its folder, not its lock entry), the push is a managed install, and this fails instead
  // of passing without the takeover.
  expect(push.stdout).toContain(`${PLUGIN} (installed outside Loopress)`)
  expect(push.stdout).toContain('Plugins synced.')
  expect(await installed(request, wp), output(push)).toMatchObject({status: 'inactive', version: VERSION})

  // Managed by Loopress now: a second push has nothing to take over.
  const again = await runCli(['plugin', 'push', '--yes'], {}, {timeoutMs: COMPOSER_TIMEOUT_MS})
  expect(again.exitCode, output(again)).toBe(0)
  expect(again.stdout).toContain('Everything is already clean.')
})
