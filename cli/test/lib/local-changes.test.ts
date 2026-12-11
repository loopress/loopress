import {spawnSync} from 'cross-spawn'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import Pull from '../../src/commands/option/pull.js'
import {findLocalChanges} from '../../src/lib/local-changes.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'

type Guarded = {dryRun: boolean; guardLocalChanges(paths: string[]): void; overwrite: boolean}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {cwd, stdio: 'ignore'})
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed`)
}

function makeCmd() {
  const cmd = new Pull([], fakeOclifConfig)
  const logs = silenceLogs(cmd)
  return {guarded: cmd as unknown as Guarded, logs}
}

describe('local changes guard', () => {
  let root: string
  let dir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lps-local-changes-'))
    dir = join(root, 'options')
    mkdirSync(dir)
    writeFileSync(join(dir, 'a.json'), '{}\n')
    git(root, 'init', '-q')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'init')
  })

  afterEach(() => {
    rmSync(root, {force: true, recursive: true})
  })

  it('reports a committed tree as clean', async () => {
    expect(findLocalChanges([dir])).toEqual({dirty: [], status: 'clean'})
  })

  it('names an edited and an untracked file', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    writeFileSync(join(dir, 'b.json'), '{}\n')

    const result = findLocalChanges([dir])

    expect(result.status).toBe('dirty')
    expect(result.dirty.toSorted((a, b) => a.localeCompare(b))).toEqual(['options/a.json', 'options/b.json'])
  })

  it('refuses a pull over an uncommitted edit and names the file', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    const {guarded} = makeCmd()

    expect(() => { guarded.guardLocalChanges([dir]); }).toThrow(/Refusing to pull over 1 file with uncommitted changes: options\/a\.json.*--overwrite/su)
  })

  it('lets --overwrite through', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    const {guarded} = makeCmd()
    guarded.overwrite = true

    expect(() => { guarded.guardLocalChanges([dir]); }).not.toThrow()
  })

  it('only lists the files in a dry run', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    const {guarded, logs} = makeCmd()
    guarded.dryRun = true

    expect(() => { guarded.guardLocalChanges([dir]); }).not.toThrow()
    expect(logs.log.mock.calls.flat().join('\n')).toContain('[dry-run] This pull would be refused')
  })

  it('pulls a committed tree as before', async () => {
    const {guarded} = makeCmd()

    expect(() => { guarded.guardLocalChanges([dir]); }).not.toThrow()
  })

  it('does not check a directory outside Git, and says so', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'lps-no-git-'))
    try {
      expect(findLocalChanges([join(outside, 'options')])).toEqual({dirty: [], status: 'no-git'})
    } finally {
      rmSync(outside, {force: true, recursive: true})
    }
  })

  it('is clean with no path to check', () => {
    expect(findLocalChanges([])).toEqual({dirty: [], status: 'clean'})
  })

  it('reads no-git when git is not on the PATH', () => {
    const {PATH} = process.env
    process.env.PATH = ''
    try {
      expect(findLocalChanges([dir])).toEqual({dirty: [], status: 'no-git'})
    } finally {
      process.env.PATH = PATH
    }
  })

  it('checks from the nearest existing directory of a path a first pull will create', () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    expect(findLocalChanges([join(dir, 'new', 'deeper')])).toEqual({dirty: [], status: 'clean'})
    expect(findLocalChanges([join(dir, 'new', 'deeper'), dir])).toEqual({dirty: ['options/a.json'], status: 'dirty'})
  })

  it('lists a rename once, by its new name', () => {
    git(root, 'config', 'status.renames', 'true')
    git(root, 'mv', 'options/a.json', 'options/c.json')
    writeFileSync(join(dir, 'd.json'), '{}\n')

    expect(findLocalChanges([dir])).toEqual({dirty: ['options/c.json', 'options/d.json'], status: 'dirty'})
  })

  it('reads every entry after a file whose name ends with R or C', () => {
    for (const name of ['aC', 'bR', 'c', 'd']) writeFileSync(join(dir, name), '')

    expect(findLocalChanges([dir]).dirty.toSorted((a, b) => a.localeCompare(b))).toEqual(['options/aC', 'options/bR', 'options/c', 'options/d'])
  })

  it('reads a status longer than 64 KiB', () => {
    const names = Array.from({length: 700}, (_, index) => `${String(index).padStart(4, '0')}-${'x'.repeat(100)}.json`)
    for (const name of names) writeFileSync(join(dir, name), '')

    expect(findLocalChanges([dir]).dirty).toHaveLength(700)
  })

  it('checks from the directory of a path that is a file', () => {
    const file = join(root, 'loopress.json')
    writeFileSync(file, '{}\n')

    expect(findLocalChanges([file])).toEqual({dirty: ['loopress.json'], status: 'dirty'})
  })
})
