import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'

// Every test runs Composer on the server, which downloads from Packagist: a few seconds on a good
// day, over the default 30 s on a slow one.
test.describe.configure({timeout: 180_000})

// Regression coverage: `composer pull` used to treat the plugin's own `{"error": "composer.lock
// not found"}` response (a legitimate "nothing pushed yet" 404) the same as a route genuinely
// missing (plugin absent/outdated), always failing with "Is the required plugin installed?"
// instead of writing composer.json alone. Must run before any other test in this file pushes a
// package: `composer push` has the server resolve and write a real composer.lock, which would
// make this fresh-site precondition false on a second run within the same suite.
test('writes nothing from a site that has never received a composer push and has no dependencies', async ({projectDir, request, runCli, wp}) => {
  // CI runs this against a fresh WordPress; a reused local instance keeps the composer.lock
  // the next test pushes, and this "nothing pushed yet" precondition can't be restored without
  // a full DB/files reset. Skip rather than fail there, the fresh-site path is still exercised
  // on every CI run.
  const lockProbe = await request.get(`${wp.url}/wp-json/loopress/v1/composer/lock`, {
    headers: {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`},
  })
  test.skip(lockProbe.ok(), 'instance already has a composer.lock from a previous run')

  const result = await runCli(['composer', 'pull'])

  expect(result.exitCode, result.stderr).toBe(0)
  expect(result.stdout).toContain('This site has no Composer dependencies, nothing written')
  expect(existsSync(join(projectDir, 'composer.json'))).toBe(false)
  expect(existsSync(join(projectDir, 'composer.lock'))).toBe(false)
})

// Regression coverage: the REST schema for composerLock used to reject the explicit `null`
// the CLI sends when there is no composer.lock yet, so this exact scenario always failed.
//
// This asserts against the REST endpoint rather than the Loopress admin page: that page is a
// React app whose fetch-after-render timing made it an unreliable thing to assert on, and the
// REST response is the actual source of truth for "did the package get installed".
test('pushes composer.json with no lock file, and the package is actually installed server-side', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  writeFileSync(
    join(projectDir, 'composer.json'),
    JSON.stringify({name: 'loopress/e2e-test', require: {'psr/log': '^3.0'}}),
  )
  rmSync(join(projectDir, 'composer.lock'), {force: true})

  const result = await runCli(['composer', 'push', '--yes'])

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain('completed on the server')

  const installedResponse = await request.get(`${wp.url}/wp-json/loopress/v1/composer/installed`, {
    headers: {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`},
  })
  expect(installedResponse.ok()).toBe(true)
  const installed = (await installedResponse.json()) as Array<{name: string}>
  expect(installed.map((pkg) => pkg.name)).toContain('psr/log')
})

// loopress.json owns the plugins, composer.json the libraries: a project with both files pushes a
// plugin pinned inactive and a library, and each push leaves the other's section alone.
test('a project with both files lands an inactive plugin and a library on the site', async ({projectDir, request, runCli, wp}) => {
  const headers = {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`}
  writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-both', require: {'psr/log': '^3.0'}}))
  rmSync(join(projectDir, 'composer.lock'), {force: true})
  const config = JSON.parse(readFileSync(join(projectDir, 'loopress.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(
    join(projectDir, 'loopress.json'),
    JSON.stringify({...config, plugins: {'classic-editor': {active: false, version: '1.6.7'}}}, null, 2),
  )

  const plugins = await runCli(['plugin', 'push', '--yes'])
  expect(plugins.exitCode, plugins.stderr).toBe(0)
  const libraries = await runCli(['composer', 'push', '--yes'])
  expect(libraries.exitCode, libraries.stderr).toBe(0)

  const list = (await (await request.get(`${wp.url}/wp-json/wp/v2/plugins`, {headers})).json()) as Array<{plugin: string; status: string}>
  expect(list.find((plugin) => plugin.plugin.startsWith('classic-editor/'))?.status).toBe('inactive')
  const installed = (await (await request.get(`${wp.url}/wp-json/loopress/v1/composer/installed`, {headers})).json()) as Array<{name: string}>
  expect(installed.map((pkg) => pkg.name)).toContain('psr/log')
  expect(installed.map((pkg) => pkg.name)).toContain('wpackagist-plugin/classic-editor')
})

// `lps composer init` writes libraries only, and a push of it succeeds on the site.
test('a fresh `composer init` scaffold pushes', async ({runCli}) => {
  const initResult = await runCli(['composer', 'init'])
  expect(initResult.exitCode, initResult.stderr).toBe(0)

  const pushResult = await runCli(['composer', 'push', '--yes'])
  expect(pushResult.exitCode, pushResult.stderr || pushResult.stdout).toBe(0)
})

// Regression test (QA 7th-pass HIGH finding): LoopressEnvironment::writeComposerJson() used
// to call ensureInitialized() (which migrates in the LoopressLib\ autoload entry by writing
// the patched JSON to disk), then immediately overwrite that same file with its own caller-
// supplied $json parameter, which never contains the key, neither the `lps composer init`
// scaffold nor a hand-written composer.json does. Net effect: any real `composer push`, the
// normal workflow, silently dropped the lib/ autoload entry every single time.
test(String.raw`a real composer push preserves the LoopressLib\ autoload entry that neither the CLI nor the scaffold ever sends`, async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  writeFileSync(
    join(projectDir, 'composer.json'),
    JSON.stringify({name: 'loopress/e2e-autoload-test', require: {'psr/log': '^3.0'}}),
  )
  rmSync(join(projectDir, 'composer.lock'), {force: true})

  const pushResult = await runCli(['composer', 'push', '--yes'])
  expect(pushResult.exitCode, pushResult.stderr).toBe(0)

  const jsonResponse = await request.get(`${wp.url}/wp-json/loopress/v1/composer/json`, {
    headers: {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`},
  })
  expect(jsonResponse.ok()).toBe(true)
  const {composerJson} = (await jsonResponse.json()) as {composerJson: string}
  const parsed = JSON.parse(composerJson) as {autoload?: {'psr-4'?: Record<string, string>}}

  expect(parsed.autoload?.['psr-4']?.['LoopressLib\\']).toBe('lib/')
})

// `lps composer rollback` puts back the composer.json of the snapshot the last push saved and
// runs Composer on it: the package that push removed comes back, the one it added goes away.
// Packagist packages only, no WordPress.org download (see the scaffold test above).
test('composer rollback undoes the last push, reinstalling what it removed and removing what it added', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const installed = async () => {
    const response = await request.get(`${wp.url}/wp-json/loopress/v1/composer/installed`, {
      headers: {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`},
    })
    expect(response.ok()).toBe(true)
    return ((await response.json()) as Array<{name: string}>).map((pkg) => pkg.name)
  }

  const push = async (require: Record<string, string>) => {
    writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-rollback', require}))
    rmSync(join(projectDir, 'composer.lock'), {force: true})
    const result = await runCli(['composer', 'push', '--yes'])
    expect(result.exitCode, result.stderr).toBe(0)
  }

  await push({'psr/log': '^3.0'})
  await push({'psr/container': '^2.0'})
  expect(await installed()).toContain('psr/container')

  const preview = await runCli(['composer', 'rollback', '--dry-run', '--json'])
  expect(preview.exitCode, preview.stderr).toBe(0)
  expect((JSON.parse(preview.stdout) as {status: string}).status).toBe('dry-run')

  const rollback = await runCli(['composer', 'rollback', '--yes'])
  expect(rollback.exitCode, `stdout:\n${rollback.stdout}\n\nstderr:\n${rollback.stderr}`).toBe(0)
  expect(rollback.stdout).toContain('Rolled back')

  const after = await installed()
  expect(after).toContain('psr/log')
  expect(after).not.toContain('psr/container')
})

// Loopress runs no Composer plugin: a package of type `composer-plugin` is refused by
// ComposerPluginRefusal (composer/installers excepted, WPackagist plugins depend on it), and the
// failed sync must put the previous manifests back.
test('a push of a Composer plugin other than composer/installers is refused and leaves the site manifests unchanged', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const headers = {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`}
  const manifests = async () => {
    const [json, lock] = await Promise.all([
      request.get(`${wp.url}/wp-json/loopress/v1/composer/json`, {headers}),
      request.get(`${wp.url}/wp-json/loopress/v1/composer/lock`, {headers}),
    ])
    return {json: await json.text(), lock: await lock.text()}
  }
  const push = async (require: Record<string, string>) => {
    writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-plugin-refusal', require}))
    rmSync(join(projectDir, 'composer.lock'), {force: true})
    return runCli(['composer', 'push', '--yes'])
  }

  const baseline = await push({'psr/log': '^3.0'})
  expect(baseline.exitCode, baseline.stderr).toBe(0)
  const before = await manifests()

  try {
    const result = await push({'phpstan/extension-installer': '^1.4'})
    expect(result.exitCode).not.toBe(0)
    expect(`${result.stderr}${result.stdout}`, 'push output').toMatch(/Composer plugin which is blocked[\s\S]*allow-plugins config/)
    expect(await manifests()).toEqual(before)
  } finally {
    // Leave the shared instance clean: the project no longer asks for the plugin.
    const cleanup = await push({'psr/log': '^3.0'})
    expect(cleanup.exitCode, cleanup.stderr).toBe(0)
  }
})

// On a local environment `require-dev` goes to the site as its own section: a pull gives it back
// under `require-dev`, never merged into `require` (which a push to production would install).
test('require-dev pushed to a local site comes back under require-dev on a pull', async ({projectDir, runCli}) => {
  const original = {name: 'loopress/e2e-dev', require: {'psr/log': '^3.0'}, 'require-dev': {'psr/container': '^2.0'}}
  writeFileSync(join(projectDir, 'composer.json'), JSON.stringify(original))
  rmSync(join(projectDir, 'composer.lock'), {force: true})

  const push = await runCli(['composer', 'push', '--yes'])
  expect(push.exitCode, push.stderr).toBe(0)

  const pull = await runCli(['composer', 'pull', '--overwrite'])
  expect(pull.exitCode, pull.stderr).toBe(0)
  const pulled = JSON.parse(readFileSync(join(projectDir, 'composer.json'), 'utf8')) as {require: Record<string, string>; 'require-dev': Record<string, string>}
  expect(Object.keys(pulled['require-dev'])).toEqual(['psr/container'])
  expect(Object.keys(pulled.require)).not.toContain('psr/container')
})

// A misspelled `require` used to remove every library without a word.
test('a composer.json with a misspelled require is refused while the site has libraries, and a removal is listed', async ({projectDir, runCli}) => {
  writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-typo', require: {'psr/log': '^3.0', 'psr/container': '^2.0'}}))
  rmSync(join(projectDir, 'composer.lock'), {force: true})
  expect((await runCli(['composer', 'push', '--yes'])).exitCode).toBe(0)

  writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-typo', requre: {'psr/log': '^3.0'}}))
  const typo = await runCli(['composer', 'push', '--yes'])
  expect(typo.exitCode).not.toBe(0)
  expect(typo.stderr).toContain('no "require" key')

  writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-typo', require: {'psr/log': '^3.0'}}))
  const preview = await runCli(['composer', 'push', '--dry-run'])
  expect(preview.exitCode, preview.stderr).toBe(0)
  expect(preview.stdout).toContain('Would remove from the site: psr/container')
})

// A project that pins only plugins has no Composer libraries: the site still has a composer.json
// and a lock (plugins go through Composer), but a pull writes neither.
test('a pull writes no composer files for a project with only a pinned plugin', async ({projectDir, runCli}) => {
  // Earlier tests of this file left libraries on the site: start from none.
  writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-empty', require: {}}))
  rmSync(join(projectDir, 'composer.lock'), {force: true})
  const clear = await runCli(['composer', 'push', '--yes'])
  expect(clear.exitCode, clear.stderr).toBe(0)
  rmSync(join(projectDir, 'composer.json'), {force: true})
  rmSync(join(projectDir, 'composer.lock'), {force: true})
  const config = JSON.parse(readFileSync(join(projectDir, 'loopress.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(
    join(projectDir, 'loopress.json'),
    JSON.stringify({...config, plugins: {'wp-crontrol': {active: false, version: 'latest'}}}, null, 2),
  )
  const push = await runCli(['plugin', 'push', '--yes'])
  expect(push.exitCode, push.stderr).toBe(0)

  const pull = await runCli(['pull', '--yes'])
  expect(pull.exitCode, pull.stderr).toBe(0)
  expect(existsSync(join(projectDir, 'composer.json'))).toBe(false)
  expect(existsSync(join(projectDir, 'composer.lock'))).toBe(false)
})

// The site adds `"require-dev": {}` to its composer.json: absent locally, that is not drift.
test('a push then a diff of a composer.json of libraries without require-dev is clean', async ({projectDir, runCli}) => {
  writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-nodev', require: {'psr/log': '^3.0'}}))
  rmSync(join(projectDir, 'composer.lock'), {force: true})

  const push = await runCli(['composer', 'push', '--yes'])
  expect(push.exitCode, push.stderr).toBe(0)

  // Take the site's composer.json as the local one, minus the empty require-dev the site adds.
  const pull = await runCli(['composer', 'pull', '--overwrite'])
  expect(pull.exitCode, pull.stderr).toBe(0)
  const path = join(projectDir, 'composer.json')
  const local = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  delete local['require-dev']
  writeFileSync(path, JSON.stringify(local, null, 4))

  const diff = await runCli(['diff', '--only', 'composer'])
  expect(diff.exitCode, diff.stdout + diff.stderr).toBe(0)
})
