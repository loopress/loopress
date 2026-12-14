import {spawnSync} from 'cross-spawn'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import Pull from '../../src/commands/option/pull.js'
import {findLocalChanges} from '../../src/lib/local-changes.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'

type Guarded = {dryRun: boolean; guardLocalChanges(paths: string[]): Promise<void>; overwrite: boolean; settleLocalChanges(): Promise<void>}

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
    expect(findLocalChanges([dir])).toMatchObject({dirty: [], status: 'clean'})
  })

  it('names an edited and an untracked file', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    writeFileSync(join(dir, 'b.json'), '{}\n')

    const result = findLocalChanges([dir])

    expect(result.status).toBe('dirty')
    expect(result.dirty.toSorted((a, b) => a.localeCompare(b))).toEqual(['options/a.json', 'options/b.json'])
  })

  it('refuses a pull that changes an uncommitted file, names it and puts every file back', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    writeFileSync(join(dir, 'c.json'), '{}\n')
    git(root, 'add', 'options/c.json')
    git(root, 'commit', '-q', '-m', 'c')
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'a.json'), '{"pulled":true}\n')
    writeFileSync(join(dir, 'c.json'), '{"pulled":true}\n')
    writeFileSync(join(dir, 'new.json'), '{}\n')

    await expect(guarded.settleLocalChanges()).rejects.toThrow(/Refusing to pull over 1 file with uncommitted changes: options\/a\.json\. Nothing was changed.*--overwrite/su)
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('{"edited":true}\n')
    expect(readFileSync(join(dir, 'c.json'), 'utf8')).toBe('{}\n')
    expect(existsSync(join(dir, 'new.json'))).toBe(false)
  })

  it('refuses a pull that deletes an uncommitted file, and writes it back', async () => {
    writeFileSync(join(dir, 'b.json'), '{"untracked":true}\n')
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    rmSync(join(dir, 'b.json'))

    await expect(guarded.settleLocalChanges()).rejects.toThrow(/options\/b\.json/u)
    expect(readFileSync(join(dir, 'b.json'), 'utf8')).toBe('{"untracked":true}\n')
  })

  it('puts back the target of an uncommitted symlink the pull wrote through', async () => {
    writeFileSync(join(root, 'target.json'), '{"mine":true}\n')
    symlinkSync(join(root, 'target.json'), join(dir, 'linked.json'))
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'linked.json'), '{"pulled":true}\n')

    await expect(guarded.settleLocalChanges()).rejects.toThrow(/options\/linked\.json/u)
    expect(readFileSync(join(root, 'target.json'), 'utf8')).toBe('{"mine":true}\n')
  })

  // `lps init` then `lps pull`: the uncommitted loopress.json is no reason to stop a pull that
  // leaves it as it is, nor one that rewrites it with the same content.
  it('lets a pull through that leaves the uncommitted files as they are', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    writeFileSync(join(dir, 'b.json'), '{}\n')
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'b.json'), '{}\n')
    writeFileSync(join(dir, 'new.json'), '{}\n')

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
    expect(readFileSync(join(dir, 'new.json'), 'utf8')).toBe('{}\n')
  })

  it('lets --overwrite through', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    const {guarded} = makeCmd()
    guarded.overwrite = true

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'a.json'), '{"pulled":true}\n')

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('{"pulled":true}\n')
  })

  it('only lists the files in a dry run', async () => {
    writeFileSync(join(dir, 'a.json'), '{"edited":true}\n')
    const {guarded, logs} = makeCmd()
    guarded.dryRun = true

    await guarded.guardLocalChanges([dir])

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
    expect(logs.log.mock.calls.flat().join('\n')).toContain('[dry-run] 1 file with uncommitted changes: options/a.json. The pull is refused if it would change them.')
  })

  it('pulls a committed tree as before', async () => {
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'a.json'), '{"pulled":true}\n')

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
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
    expect(findLocalChanges([join(dir, 'new', 'deeper')])).toMatchObject({dirty: [], status: 'clean'})
    expect(findLocalChanges([join(dir, 'new', 'deeper'), dir])).toMatchObject({dirty: ['options/a.json'], status: 'dirty'})
  })

  it('lists a rename once, by its new name', () => {
    git(root, 'config', 'status.renames', 'true')
    git(root, 'mv', 'options/a.json', 'options/c.json')
    writeFileSync(join(dir, 'd.json'), '{}\n')

    expect(findLocalChanges([dir])).toMatchObject({dirty: ['options/c.json', 'options/d.json'], status: 'dirty'})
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

    expect(findLocalChanges([file])).toMatchObject({dirty: ['loopress.json'], status: 'dirty'})
  })
})

describe('local changes guard outside Git', () => {
  let root: string
  let dir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lps-no-git-'))
    dir = join(root, 'options')
    mkdirSync(dir)
    writeFileSync(join(dir, 'a.json'), '{}\n')
  })

  afterEach(() => {
    rmSync(root, {force: true, recursive: true})
  })

  it('refuses a pull that changes an existing file and puts every file back', async () => {
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'a.json'), '{"pulled":true}\n')
    writeFileSync(join(dir, 'new.json'), '{}\n')

    await expect(guarded.settleLocalChanges()).rejects.toThrow(/Not in a Git repository.*a\.json.*Nothing was changed.*--overwrite.*git init/su)
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('{}\n')
    expect(existsSync(join(dir, 'new.json'))).toBe(false)
  })

  it('refuses a pull that deletes an existing file', async () => {
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    rmSync(join(dir, 'a.json'))

    await expect(guarded.settleLocalChanges()).rejects.toThrow(/a\.json/u)
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('{}\n')
  })

  it('lets --overwrite through', async () => {
    const {guarded} = makeCmd()
    guarded.overwrite = true

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'a.json'), '{"pulled":true}\n')

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('{"pulled":true}\n')
  })

  it('lets a pull through that only creates files or rewrites identical content', async () => {
    const {guarded} = makeCmd()

    await guarded.guardLocalChanges([dir])
    writeFileSync(join(dir, 'a.json'), '{}\n')
    writeFileSync(join(dir, 'new.json'), '{}\n')

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
  })

  it('lets a first pull into a missing directory through', async () => {
    const {guarded} = makeCmd()
    const fresh = join(root, 'fresh')

    await guarded.guardLocalChanges([fresh])
    mkdirSync(fresh)
    writeFileSync(join(fresh, 'x.json'), '{}\n')

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
  })

  it('lists the existing files in a dry run and refuses nothing', async () => {
    const {guarded, logs} = makeCmd()
    guarded.dryRun = true

    await guarded.guardLocalChanges([dir])

    await expect(guarded.settleLocalChanges()).resolves.toBeUndefined()
    expect(logs.log.mock.calls.flat().join('\n')).toContain('[dry-run] Not in a Git repository')
  })
})
