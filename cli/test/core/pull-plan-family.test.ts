import {spawnSync} from 'cross-spawn'
import {mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import AcfPull from '../../src/commands/acf/pull.js'
import CptPull from '../../src/commands/cpt/pull.js'
import FormPull from '../../src/commands/form/pull.js'
import HookPull from '../../src/commands/hook/pull.js'
import MenuPull from '../../src/commands/menu/pull.js'
import MetaPull from '../../src/commands/meta/pull.js'
import PatternPull from '../../src/commands/pattern/pull.js'
import RolePull from '../../src/commands/role/pull.js'
import RoutePull from '../../src/commands/route/pull.js'
import SnippetPull from '../../src/commands/snippet/pull.js'
import TaxonomyPull from '../../src/commands/taxonomy/pull.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../helpers/listr.js')
  return createListrMock()
})

// Every pull that goes through pullDirectory, so through the one pull plan: the guard rules of
// #529 (an uncommitted file is never changed) and #625 (only the files the pull changes are
// refused) are checked once per resource, so dropping either from core/pull-plan.ts fails them all.
const FAMILY = {
  acf: AcfPull,
  cpt: CptPull,
  form: FormPull,
  hook: HookPull,
  menu: MenuPull,
  meta: MetaPull,
  pattern: PatternPull,
  role: RolePull,
  route: RoutePull,
  snippet: SnippetPull,
  taxonomy: TaxonomyPull,
}

// One item every resource can read: each takes the fields it knows.
const ITEM = {args: {label: 'One'}, content: '<?php\n', filename: 'one', id: 1, items: [], key: 'group_one', name: 'One', settings: {form_title: 'One'}, slug: 'one', type: 'php', warnings: []}

type Internals = {dryRun: boolean; localConfig: {rootDir: string}; overwrite: boolean; siteConfig: unknown; wpClient: unknown}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {cwd, stdio: 'ignore'})
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed`)
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, {recursive: true, withFileTypes: true}).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

describe.each(Object.entries(FAMILY))('%s pull through the pull plan', (_name, Command) => {
  let root: string
  let dir: string

  async function pull(): Promise<void> {
    const cmd = new Command([dir], fakeOclifConfig)
    const internals = cmd as unknown as Internals
    internals.dryRun = false
    internals.overwrite = false
    internals.localConfig = {rootDir: root}
    internals.siteConfig = makeEnv('local', 'https://acme.com')
    internals.wpClient = {
      get: async () => [ITEM],
      post: async (_endpoint: string, body: {objects?: unknown}) => body.objects,
    }
    silenceLogs(cmd)
    await cmd.run()
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lps-pull-plan-family-'))
    dir = join(root, 'resource')
    git(root, 'init', '-q')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
    await pull()
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'pulled')
  })

  afterEach(() => {
    rmSync(root, {force: true, recursive: true})
  })

  it('refuses to change an uncommitted file, and writes nothing', async () => {
    const files = filesUnder(dir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) writeFileSync(file, 'edited\n')

    await expect(pull()).rejects.toThrow(/Refusing to pull over \d+ files? with uncommitted changes: .*Nothing was changed/u)
    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('edited\n')
  })

  // Git reports its root as a real path: a project reached through a symlink (macOS /tmp, a
  // Windows 8.3 short name) must still see its uncommitted files.
  it('refuses an uncommitted file reached through a symlinked path', async () => {
    const files = filesUnder(dir)
    for (const file of files) writeFileSync(file, 'edited\n')
    const linked = `${root}-link`
    symlinkSync(root, linked, 'junction')
    dir = join(linked, 'resource')

    try {
      await expect(pull()).rejects.toThrow(/Refusing to pull over/u)
    } finally {
      rmSync(linked, {force: true})
    }

    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('edited\n')
  })

  it('goes on when the uncommitted files are ones it leaves as they are', async () => {
    // Next to a pulled file: ACF pulls each type's own directory.
    const notes = join(dirname(filesUnder(dir)[0] ?? join(dir, 'x')), 'notes.txt')
    writeFileSync(notes, 'mine\n')

    await expect(pull()).resolves.not.toThrow()
    expect(readFileSync(notes, 'utf8')).toBe('mine\n')
  })
})
