import {mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {cutCli} from './helpers/cut-cli.js'
import {expect, output, test} from './helpers/environment.js'
import {restDelete, restGet, restPut, uniqueSlug} from './helpers/rest.js'

// A push (or a rollback) killed between its writes: the undo point saved before the first write
// lets `rollback` put the site back.

type Request = Parameters<typeof restGet>[0]
type Wp = Parameters<typeof restGet>[1]

const OPTION_WRITE = /\/loopress\/v1\/options\//u
const NAMES = ['a', 'b', 'c', 'd']

function writeOptions(projectDir: string, prefix: string, value: string): void {
  mkdirSync(join(projectDir, 'options'), {recursive: true})
  for (const name of NAMES) {
    writeFileSync(join(projectDir, 'options', `${prefix}_${name}.json`), JSON.stringify({autoload: 'off', name: `${prefix}_${name}`, value}))
  }
}

async function values(request: Request, wp: Wp, prefix: string): Promise<unknown[]> {
  return Promise.all(NAMES.map(async (name) => ((await (await restGet(request, wp, `loopress/v1/options/${prefix}_${name}`)).json()) as {value: unknown}).value))
}

let prefix = ''
test.beforeEach(() => {
  prefix = `e2e_cut_${uniqueSlug('')}`
})
test.afterEach(async ({request, wp}) => {
  for (const name of NAMES) await restDelete(request, wp, `loopress/v1/options/${prefix}_${name}`)
  for (const name of ['kept', 'gone', 'added']) await restDelete(request, wp, `loopress/v1/hook-files/${prefix.replaceAll('_', '-')}-${name}`)
})

test.setTimeout(90_000)

for (const afterWrite of [1, 2, 4]) {
  test(`an option push killed after write ${afterWrite} of 4 is undone by the next rollback`, async ({homeDir, projectDir, request, runCli, wp}) => {
    writeOptions(projectDir, prefix, 'v1')
    expect((await runCli(['option', 'push'])).exitCode).toBe(0)
    writeOptions(projectDir, prefix, 'v2')
    await cutCli(['option', 'push'], {afterWrite, homeDir, path: OPTION_WRITE, projectDir, wp})
    expect((await values(request, wp, prefix)).filter((value) => value === 'v2')).toHaveLength(afterWrite)

    // Not an outside change: it says the push was cut, and asks.
    const asked = await runCli(['option', 'rollback'])
    expect(asked.exitCode).not.toBe(0)
    expect(output(asked)).toContain('did not finish')
    expect(output(asked)).not.toContain('outside Loopress')

    const rollback = await runCli(['option', 'rollback', '--yes'])
    expect(rollback.exitCode, output(rollback)).toBe(0)
    expect(await values(request, wp, prefix)).toEqual(['v1', 'v1', 'v1', 'v1'])

    // The site is Loopress's again: the push goes through with no --overwrite.
    const push = await runCli(['option', 'push'])
    expect(push.exitCode, output(push)).toBe(0)
    expect(await values(request, wp, prefix)).toEqual(['v2', 'v2', 'v2', 'v2'])
  })
}

test('an edit made in wp-admin after the cut is not overwritten without --overwrite', async ({homeDir, projectDir, request, runCli, wp}) => {
  writeOptions(projectDir, prefix, 'v1')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  writeOptions(projectDir, prefix, 'v2')
  await cutCli(['option', 'push'], {afterWrite: 2, homeDir, path: OPTION_WRITE, projectDir, wp})
  await restPut(request, wp, `loopress/v1/options/${prefix}_d`, {value: 'edited'})

  const refused = await runCli(['option', 'rollback', '--yes'])
  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).toContain('did not finish')
  expect(output(refused)).toContain('--overwrite')
  expect(await values(request, wp, prefix)).toEqual(['v2', 'v2', 'v1', 'edited'])
})

test('the push killed halfway can also just be run again', async ({homeDir, projectDir, request, runCli, wp}) => {
  writeOptions(projectDir, prefix, 'v1')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  writeOptions(projectDir, prefix, 'v2')
  await cutCli(['option', 'push'], {afterWrite: 2, homeDir, path: OPTION_WRITE, projectDir, wp})
  // Another change before the retry: what the cut push wrote is no outside change.
  writeOptions(projectDir, prefix, 'v3')

  const push = await runCli(['option', 'push'])
  expect(push.exitCode, output(push)).toBe(0)
  expect(await values(request, wp, prefix)).toEqual(['v3', 'v3', 'v3', 'v3'])
})

test('a rollback killed halfway is finished by running it again', async ({homeDir, projectDir, request, runCli, wp}) => {
  writeOptions(projectDir, prefix, 'v1')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  writeOptions(projectDir, prefix, 'v2')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  await cutCli(['option', 'rollback', '--yes'], {afterWrite: 2, homeDir, path: OPTION_WRITE, projectDir, wp})
  expect((await values(request, wp, prefix)).filter((value) => value === 'v1')).toHaveLength(2)

  const rollback = await runCli(['option', 'rollback', '--yes'])
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(await values(request, wp, prefix)).toEqual(['v1', 'v1', 'v1', 'v1'])
})

test('a hook push killed once its batch landed is undone by the next rollback', async ({homeDir, projectDir, runCli, wp}) => {
  const hooks = join(projectDir, 'hooks')
  mkdirSync(hooks, {recursive: true})
  // A hook file name takes hyphens, no underscore.
  const slug = prefix.replaceAll('_', '-')
  const className = (name: string) => `${slug}-${name}`.replaceAll(/(?:^|-)(\w)/gu, (_match, letter: string) => letter.toUpperCase())
  const file = (name: string, version: string) =>
    `<?php\n\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Action;\n\nfinal class ${className(name)}\n{\n    #[Action('init')]\n    public function run(): void\n    {\n        // ${version}\n    }\n}\n`
  const write = (name: string, version: string) => {
    writeFileSync(join(hooks, `${slug}-${name}.php`), file(name, version))
  }

  write('kept', 'v1')
  write('gone', 'v1')
  const first = await runCli(['hook', 'push', '--yes'])
  expect(first.exitCode, output(first)).toBe(0)

  // One hook changed, one added, one removed, in one batch request.
  write('kept', 'v2')
  write('added', 'v1')
  rmSync(join(hooks, `${slug}-gone.php`))
  await cutCli(['hook', 'push', '--yes'], {afterWrite: 1, homeDir, path: /\/hook-files\/batch/u, projectDir, wp})
  const cut = await runCli(['hook', 'list'])
  expect(cut.stdout).toContain(`${slug}-added`)
  expect(cut.stdout).not.toContain(`${slug}-gone`)

  const rollback = await runCli(['hook', 'rollback', '--yes'])
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(output(rollback)).toContain('did not finish')
  const back = await runCli(['hook', 'list'])
  expect(back.stdout).toContain(`${slug}-gone`)
  expect(back.stdout).not.toContain(`${slug}-added`)
})

test('an app push killed during its upload is undone by the next rollback, the files it replaced included', async ({homeDir, projectDir, request, runCli, wp}) => {
  const name = prefix.replaceAll('_', '-')
  const dist = join(projectDir, 'apps', name, 'dist')
  const write = (version: number) => {
    mkdirSync(join(dist, 'assets'), {recursive: true})
    writeFileSync(join(projectDir, 'apps', name, 'loopress.app.json'), '{}')
    // The same file names in both builds: the upload overwrites what the site serves.
    writeFileSync(join(dist, 'assets', 'app.js'), `export const v = ${version}`)
    writeFileSync(join(dist, 'index.html'), `<!doctype html><html><head><script type="module" src="/assets/app.js"></script></head><body>${version}</body></html>`)
  }

  const served = async () => (await request.get(`${wp.url}/wp-content/loopress/apps/${name}/assets/app.js`)).text()
  write(1)
  expect((await runCli(['app', 'push', name])).exitCode).toBe(0)
  write(2)
  await cutCli(['app', 'push', name], {afterWrite: 1, homeDir, path: /\/assets/u, projectDir, wp})
  expect(await served()).toBe('export const v = 2')

  const rollback = await runCli(['app', 'rollback', '--yes'])
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(await served()).toBe('export const v = 1')

  // Committed this time, but the answer never came back.
  await cutCli(['app', 'push', name], {afterWrite: 1, homeDir, path: /\/commit/u, projectDir, wp})
  const again = await runCli(['app', 'rollback', '--yes'])
  expect(again.exitCode, output(again)).toBe(0)
  expect(await served()).toBe('export const v = 1')
  await runCli(['app', 'rm', name, '--yes'])
})
