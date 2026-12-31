import {mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test, unwrap} from './helpers/environment.js'
import {restDelete, restGet, restPut, uniqueSlug} from './helpers/rest.js'

// The guards shared by every `<resource> rollback` (rollback-command.ts), driven through options
// because WordPress-side changes are one REST call away. rollback.spec.ts covers the snippet
// round trip, the per-resource specs a plain rollback each.

function writeOption(projectDir: string, name: string, value: unknown): void {
  mkdirSync(join(projectDir, 'options'), {recursive: true})
  writeFileSync(join(projectDir, 'options', `${name}.json`), JSON.stringify({autoload: 'off', name, value}))
}

function uniqueName(): string {
  return `e2e_opt_rb_${uniqueSlug('')}`
}

async function remoteValue(request: Parameters<typeof restGet>[0], wp: Parameters<typeof restGet>[1], name: string): Promise<unknown> {
  return ((await (await restGet(request, wp, `loopress/v1/options/${name}`)).json()) as {value: unknown}).value
}

const created: string[] = []
test.afterEach(async ({request, wp}) => {
  for (const name of created.splice(0)) await restDelete(request, wp, `loopress/v1/options/${name}`)
})

test('refuses to roll back over a WordPress-side change made since the push, unless --overwrite', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const name = uniqueName()
  created.push(name)
  writeOption(projectDir, name, 'v1')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  writeOption(projectDir, name, 'v2')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  await restPut(request, wp, `loopress/v1/options/${name}`, {value: 'edited in wp-admin'})

  const refused = await runCli(['option', 'rollback'])
  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).toContain('has changed on')
  expect(output(refused)).toContain('Re-run with --overwrite to roll back anyway')
  expect(await remoteValue(request, wp, name)).toBe('edited in wp-admin')

  const forced = await runCli(['option', 'rollback', '--overwrite'])
  expect(forced.exitCode, output(forced)).toBe(0)
  expect(await remoteValue(request, wp, name)).toBe('v1')
})

test('--dry-run shows what would be restored without restoring it', async ({projectDir, request, runCli, wp}) => {
  const name = uniqueName()
  created.push(name)
  writeOption(projectDir, name, 'v1')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  writeOption(projectDir, name, 'v2')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)

  const dryRun = await runCli(['option', 'rollback', '--dry-run'])

  expect(dryRun.exitCode, output(dryRun)).toBe(0)
  expect(dryRun.stdout).toContain('This would restore')
  expect(dryRun.stdout).toContain(name)
  expect(await remoteValue(request, wp, name)).toBe('v2')
})

test('--to restores an older snapshot than the latest one', async ({projectDir, request, runCli, wp}) => {
  const name = uniqueName()
  created.push(name)
  for (const value of ['v1', 'v2', 'v3']) {
    writeOption(projectDir, name, value)
    expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  }

  // Most recent first: [before v3 (= v2), before v2 (= v1), before v1].
  const list = await runCli(['option', 'rollback', '--list', '--json'])
  const {snapshots} = JSON.parse(list.stdout) as {snapshots: Array<{id: string}>}
  expect(snapshots.length).toBeGreaterThanOrEqual(3)

  const rollback = await runCli(['option', 'rollback', '--to', snapshots[1].id, '--overwrite'])
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(await remoteValue(request, wp, name)).toBe('v1')
})

test('an item the rolled-back push created is reported, not deleted', async ({projectDir, request, runCli, wp}) => {
  const first = uniqueName()
  const added = uniqueName()
  created.push(first, added)
  writeOption(projectDir, first, 'v1')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)
  writeOption(projectDir, added, 'new in the second push')
  writeOption(projectDir, first, 'v2')
  expect((await runCli(['option', 'push'])).exitCode).toBe(0)

  const rollback = await runCli(['option', 'rollback', '--yes'])

  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(output(rollback)).toContain('will NOT be removed')
  expect(output(rollback)).toContain(added)
  expect(await remoteValue(request, wp, first)).toBe('v1')
  expect(await remoteValue(request, wp, added)).toBe('new in the second push')
})

// A rollback pushes only the options it restores: what it records must not make the next push take
// every other tracked option for an outside edit, from this machine or from a fresh checkout (CI).
for (const from of ['the same machine', 'a fresh checkout']) {
  test(`after a rollback, a push of another option from ${from} goes through`, async ({projectDir, request, runCli, wp}) => {
    const rolledBack = uniqueName()
    const other = uniqueName()
    created.push(rolledBack, other)
    writeOption(projectDir, rolledBack, 'v1')
    writeOption(projectDir, other, 'v1')
    expect((await runCli(['option', 'push'])).exitCode).toBe(0)
    writeOption(projectDir, rolledBack, 'v2')
    expect((await runCli(['option', 'push'])).exitCode).toBe(0)
    const rollback = await runCli(['option', 'rollback'])
    expect(rollback.exitCode, output(rollback)).toBe(0)
    writeOption(projectDir, rolledBack, 'v1')

    if (from === 'a fresh checkout') rmSync(join(projectDir, '.loopress'), {force: true, recursive: true})
    writeOption(projectDir, other, 'v2')
    const push = await runCli(['option', 'push'])
    expect(push.exitCode, output(push)).toBe(0)
    expect(await remoteValue(request, wp, other)).toBe('v2')

    // An edit made in wp-admin is still refused.
    if (from === 'a fresh checkout') rmSync(join(projectDir, '.loopress'), {force: true, recursive: true})
    await restPut(request, wp, `loopress/v1/options/${other}`, {value: 'edited in wp-admin'})
    writeOption(projectDir, other, 'v3')
    const refused = await runCli(['option', 'push'])
    expect(refused.exitCode, output(refused)).not.toBe(0)
    expect(output(refused)).toContain('outside Loopress')
  })
}

// A snapshot over 1 MB is refused by the site: the latest one stored is then of an earlier push, and
// restoring it from CI or another clone would undo more than the last push.
test('from a fresh checkout, a push whose snapshot was too large is not rolled back to an older one', async ({projectDir, request, runCli, wp}) => {
  const name = uniqueName()
  created.push(name)
  const push = async (letter: string, length: number) => {
    writeOption(projectDir, name, letter.repeat(length))
    const result = await runCli(['option', 'push', '--overwrite'])
    expect(result.exitCode, output(result)).toBe(0)
    return result
  }

  await push('a', 5)
  await push('b', 600_000)
  expect(output(await push('c', 600_000))).toContain('413')
  rmSync(join(projectDir, '.loopress'), {force: true, recursive: true})

  const rollback = await runCli(['option', 'rollback', '--yes', '--overwrite'])
  expect(rollback.exitCode, output(rollback)).not.toBe(0)
  expect(unwrap(output(rollback))).toContain('left no snapshot')
  expect(String(await remoteValue(request, wp, name)).slice(0, 5)).toBe('ccccc')

  // The next snapshot that fits is the last push's again.
  await push('d', 5)
  rmSync(join(projectDir, '.loopress'), {force: true, recursive: true})
  const again = await runCli(['option', 'rollback', '--yes'])
  expect(again.exitCode, output(again)).toBe(0)
  expect(String(await remoteValue(request, wp, name)).slice(0, 5)).toBe('ccccc')
})
