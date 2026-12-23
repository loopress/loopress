import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {DEFAULT_DIRECTORIES, findPathOutside} from '../../src/lib/confine-paths.js'

let project: string
let elsewhere: string

beforeEach(async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'confine-')))
  project = join(base, 'project')
  elsewhere = join(base, 'elsewhere')
  await mkdir(join(project, 'snippets'), {recursive: true})
  await mkdir(elsewhere)
})

afterEach(() => rm(join(project, '..'), {force: true, recursive: true}))

const config = (value: unknown) => writeFile(join(project, 'loopress.json'), JSON.stringify(value))

describe('findPathOutside', () => {
  it('knows the default directory of every CLI resource', async () => {
    // Loaded from the workspace's sources, like cli-parity.test.ts: the CLI does not export it.
    const source = new URL('../../../cli/src/resources/index.ts', import.meta.url).href
    const {RESOURCES} = (await import(/* @vite-ignore */ source)) as {RESOURCES: {directory?: {configKey: string; default: string}}[]}
    const defaults = RESOURCES.flatMap(({directory}) => (directory ? [[directory.configKey, directory.default]] : []))
    expect(defaults.length).toBeGreaterThan(0)
    expect(DEFAULT_DIRECTORIES).toEqual({...Object.fromEntries(defaults), blockCssDir: 'theme/blocks'})
  })

  it('accepts a normal relative path and the default config', async () => {
    await config({snippetDir: 'snippets'})
    expect(await findPathOutside(project, ['snippet', 'push', './snippets', '--env', 'staging'])).toBeUndefined()
    expect(await findPathOutside(project, ['snippet', 'push', 'new/dir'])).toBeUndefined()
  })

  it('does not read an option name as a path, but still checks --path', async () => {
    expect(await findPathOutside(project, ['option', 'rm', '/custom-option'])).toBeUndefined()
    expect(await findPathOutside(project, ['option', 'rm', '/custom-option', '--path', elsewhere])).toBe(elsewhere)
  })

  it('refuses a path argument outside the working directory', async () => {
    expect(await findPathOutside(project, ['snippet', 'push', elsewhere])).toBe(elsewhere)
    expect(await findPathOutside(project, ['snippet', 'push', '../elsewhere'])).toBe(elsewhere)
  })

  it('refuses a resource directory that is absolute or escapes with ..', async () => {
    await config({snippetDir: elsewhere})
    expect(await findPathOutside(project, ['snippet', 'push'])).toBe(elsewhere)
    await config({hookDir: '../elsewhere'})
    expect(await findPathOutside(project, ['hook', 'push'])).toBe(elsewhere)
  })

  it('refuses a rootDir outside', async () => {
    await config({rootDir: '..'})
    expect(await findPathOutside(project, ['push'])).toBeDefined()
  })

  it('refuses a symlink inside the working directory pointing outside', async () => {
    await symlink(elsewhere, join(project, 'link'), 'junction')
    expect(await findPathOutside(project, ['snippet', 'push', 'link'])).toBeDefined()
    expect(await findPathOutside(project, ['snippet', 'push', 'link/sub'])).toBeDefined()
    await config({formDir: 'link'})
    expect(await findPathOutside(project, ['form', 'push'])).toBeDefined()
  })
})
