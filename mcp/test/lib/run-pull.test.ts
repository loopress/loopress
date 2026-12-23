import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const runLps = vi.hoisted(() => vi.fn().mockResolvedValue({data: {ok: true}, ok: true}))
vi.mock('../../src/lib/run-lps.js', () => ({runLps}))

const {runPull} = await import('../../src/lib/run-pull.js')

let base: string
let project: string
let elsewhere: string
let previousCwd: string

beforeEach(async () => {
  runLps.mockClear()
  previousCwd = process.cwd()
  base = await realpath(await mkdtemp(join(tmpdir(), 'run-pull-')))
  project = join(base, 'project')
  elsewhere = join(base, 'elsewhere')
  await mkdir(join(project, 'acf'), {recursive: true})
  await mkdir(elsewhere)
  process.chdir(project)
})

afterEach(async () => {
  process.chdir(previousCwd)
  await rm(base, {force: true, recursive: true})
})

async function refused(args: string[]) {
  const result = await runPull(args)
  expect(result.ok).toBe(false)
  expect(runLps).not.toHaveBeenCalled()
  if (result.ok) throw new Error('expected a refusal')
  expect(result.error.name).toBe('PATH_OUTSIDE_WORKING_DIRECTORY')
  expect(result.error.message).toContain('outside the working directory')
  expect(result.error.message).toContain('`lps`')
}

describe('runPull', () => {
  it('refuses an absolute path', () => refused(['acf', 'pull', elsewhere]))

  it('refuses a ../.. path', () => refused(['acf', 'pull', '../../etc']))

  it('refuses a symlink to outside', async () => {
    await symlink(elsewhere, join(project, 'link'))
    await refused(['acf', 'pull', 'link'])
  })

  it('refuses a nested symlink', async () => {
    await symlink(elsewhere, join(project, 'acf', 'inner'))
    await refused(['acf', 'pull', 'acf/inner/deeper'])
  })

  it('refuses a nonexistent path under an outside symlink', async () => {
    await symlink(elsewhere, join(project, 'link'))
    await refused(['acf', 'pull', 'link/not/yet/there'])
  })

  it('refuses a loopress.json with an outside rootDir on the bulk pull', async () => {
    await writeFile(join(project, 'loopress.json'), JSON.stringify({rootDir: '../elsewhere'}))
    await refused(['pull'])
  })

  it('refuses a default destination that is a symlink pointing outside', async () => {
    await writeFile(join(project, 'loopress.json'), JSON.stringify({rootDir: 'data'}))
    await mkdir(join(project, 'data'))
    await symlink(elsewhere, join(project, 'data', 'acf'))
    await refused(['acf', 'pull'])
  })

  it('refuses a symlink pointing outside inside a default destination', async () => {
    await symlink(elsewhere, join(project, 'acf', 'field-groups'))
    await refused(['acf', 'pull'])
  })

  it('refuses a dangling symlink to a file outside', async () => {
    await symlink(join(elsewhere, 'new.json'), join(project, 'acf', 'new.json'))
    await refused(['acf', 'pull'])
  })

  it.each(['staging', 'unrelated'])('ignores a symlink no pull writes to (%s)', async (name) => {
    await symlink(elsewhere, join(project, name))
    expect((await runPull(['acf', 'pull', '--env', 'staging'])).ok).toBe(true)
    expect(runLps).toHaveBeenCalled()
  })

  it('does not read a command word as a path', async () => {
    await writeFile(join(project, 'loopress.json'), JSON.stringify({rootDir: 'data'}))
    await symlink(elsewhere, join(project, 'plugin'))
    expect((await runPull(['plugin', 'pull', '--plugin', 'plugin'])).ok).toBe(true)
  })

  it('refuses a loopress.json with an outside directory on a pull without a path', async () => {
    await writeFile(join(project, 'loopress.json'), JSON.stringify({acfDir: elsewhere}))
    await refused(['acf', 'pull'])
    await refused(['pull'])
  })

  it('checks only what the pull of one resource writes', async () => {
    await symlink(elsewhere, join(project, 'theme'))
    for (const args of [['plugin', 'pull'], ['theme', 'version', 'pull'], ['composer', 'pull'], ['acf', 'pull']]) {
      expect((await runPull(args)).ok).toBe(true)
    }

    runLps.mockClear()
    await refused(['theme', 'pull'])
    await refused(['theme', 'style', 'pull'])
    await refused(['pull'])
  })

  it('checks the path argument instead of the directory it replaces', async () => {
    await writeFile(join(project, 'loopress.json'), JSON.stringify({acfDir: elsewhere}))
    expect((await runPull(['acf', 'pull', 'acf'])).ok).toBe(true)
  })

  it.each([
    ['plugin', 'loopress.json'],
    ['composer', 'composer.lock'],
    ['route', 'api'],
    ['route', 'loopress.json'],
    ['acf', '.loopress'],
  ])('refuses %s pull when %s is a symlink pointing outside', async (topic, name) => {
    await symlink(join(elsewhere, 'target'), join(project, name))
    await refused([topic, 'pull'])
  })

  it.each([
    ['route', 'apiDir'],
    ['snippet', 'snippetsDir'],
  ])('refuses %s pull when the former key %s points outside', async (topic, key) => {
    await writeFile(join(project, 'loopress.json'), JSON.stringify({[key]: '../elsewhere'}))
    await refused([topic, 'pull'])
  })

  it('follows a symlink before the .. after it in a dangling target', async () => {
    await mkdir(join(elsewhere, 'child'))
    await symlink(join(elsewhere, 'child'), join(project, 'jump'))
    await symlink('../jump/../victim.json', join(project, 'acf', 'group_demo.json'))
    await refused(['acf', 'pull'])
  })

  it('refuses a symlink pointing outside behind a directory symlink that stays inside', async () => {
    await mkdir(join(project, 'storage'))
    await symlink(join(elsewhere, 'group_demo.json'), join(project, 'storage', 'group_demo.json'))
    await symlink(join(project, 'storage'), join(project, 'acf', 'field-groups'))
    await refused(['acf', 'pull'])
  })

  it('accepts symlinks that stay inside, a cycle and a loop included', async () => {
    await mkdir(join(project, 'storage'))
    await symlink(join(project, 'storage'), join(project, 'acf', 'field-groups'))
    await symlink(join(project, 'acf'), join(project, 'storage', 'back'))
    await symlink(join(project, 'storage', 'new.json'), join(project, 'acf', 'dangling.json'))
    await symlink('loop.json', join(project, 'acf', 'loop.json'))
    expect((await runPull(['acf', 'pull'])).ok).toBe(true)
  })

  it('pulls a normal relative path', async () => {
    const result = await runPull(['acf', 'pull', 'acf', '--env', 'staging'])
    expect(result.ok).toBe(true)
    expect(runLps).toHaveBeenCalledWith(['acf', 'pull', 'acf', '--env', 'staging'], {})
  })
})
