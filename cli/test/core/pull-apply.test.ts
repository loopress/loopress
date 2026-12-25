import type * as fsPromises from 'node:fs/promises'

import {spawnSync} from 'cross-spawn'
import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, relative} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeLastSeen} from '../../src/adapters/state/last-seen.js'
import {basenameKey} from '../../src/core/find-orphaned-files.js'
import {
  type DirectoryPullHooks,
  type DirectoryPullOptions,
  type FilesPull,
  type PullApplyContext,
  pullDirectory,
  pullFiles,
  refuseOrGoOn,
  removeOrphanedFiles,
} from '../../src/core/pull-apply.js'
import {outputsOf, resetListrInstances, titlesOf} from '../helpers/listr.js'

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../helpers/listr.js')
  return createListrMock()
})
const prompt = vi.hoisted(() => ({confirm: vi.fn(), interactive: false}))
vi.mock('@inquirer/prompts', () => ({confirm: prompt.confirm}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => prompt.interactive}))
const disk = vi.hoisted(() => ({realpathFails: false}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return {
    ...fs,
    async realpath(path: string) {
      if (disk.realpathFails) throw new Error('EPERM')
      return fs.realpath(path)
    },
  }
})

type Item = {name: string}
type Context = DirectoryPullHooks & PullApplyContext

const bytes = (text: string): Uint8Array => Buffer.from(text)
const later = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 2)
  })

describe('the apply of a pull', () => {
  let root: string
  let dir: string
  let logs: string[]
  let baselines: unknown[][]

  beforeEach(() => {
    const created = mkdtempSync(join(tmpdir(), 'lps-pull-apply-'))
    // The long name Git prints: on Windows, tmpdir() is a short one that only a native realpath expands.
    root = realpathSync.native(created)
    dir = join(root, 'res')
    logs = []
    baselines = []
    prompt.interactive = false
    prompt.confirm.mockReset()
    disk.realpathFails = false
    resetListrInstances()
  })

  afterEach(() => {
    rmSync(root, {force: true, recursive: true})
  })

  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(dir, path)), {recursive: true})
    writeFileSync(join(dir, path), content)
  }

  const read = (path: string): string | undefined => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), 'utf8') : undefined)

  function git(...args: string[]): void {
    const result = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {cwd: root, stdio: 'ignore'})
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed`)
  }

  // Everything written so far is committed: nothing is protected.
  function commitAll(): void {
    git('init', '-q')
    git('add', '.')
    git('commit', '-q', '--allow-empty', '-m', 'all')
  }

  function context(overrides: Partial<Context> = {}): Context {
    return {
      async commitLastSeen(path) {
        logs.push(`committed ${relative(root, path)}`)
      },
      dryRun: false,
      envName: 'test',
      jsonEnabled: () => false,
      log(message) {
        logs.push(message)
      },
      overwrite: false,
      planOnly: false,
      recordPullBaseline(...args) {
        baselines.push(args)
      },
      refuse(message) {
        throw new Error(message)
      },
      removeOrphanedFiles: async () => true,
      rootDir: root,
      warn(message) {
        logs.push(`warning: ${message}`)
      },
      yes: false,
      ...overrides,
    }
  }

  const options = (overrides: Partial<DirectoryPullOptions<Item>> = {}): DirectoryPullOptions<Item> => ({
    dryRunMessage: 'pull 1 item',
    files: ({name}) => [{content: `${name} from the site`, path: `${name}.json`}],
    orphanReason: 'gone from the site',
    orphans: {keep: new Set(['a']), matcher: {extensions: ['.json'], key: basenameKey}, resource: 'form'},
    pulledMessage: 'Pulled 1 item',
    title: ({name}) => name,
    ...overrides,
  })

  describe('pullDirectory()', () => {
    it.each([
      [[], ['[dry-run] pull 1 item']],
      [['gone'], ['[dry-run] pull 1 item', '[dry-run] Would remove 1 local file gone from the site: gone.json']],
      [['gone', 'old'], ['[dry-run] pull 1 item', '[dry-run] Would remove 2 local files gone from the site: gone.json, old.json']],
    ])('lists the orphans %j a dry run would remove, writing nothing', async (orphans, lines) => {
      for (const name of orphans) write(`${name}.json`, 'mine')
      commitAll()
      await writeLastSeen(root, 'form', 'test', {keys: orphans})

      const result = await pullDirectory(context({dryRun: true}), dir, [{name: 'a'}], options())

      expect(result).toEqual({kept: [], orphans: orphans.map((name) => `${name}.json`)})
      expect(logs).toEqual(lines)
      expect(read('a.json')).toBeUndefined()
      expect(baselines).toEqual([])
    })

    it('writes each item, records the baseline, then says so', async () => {
      commitAll()

      const result = await pullDirectory(context(), dir, [{name: 'a'}], options())

      expect(result).toEqual({kept: [], orphans: []})
      expect(read('a.json')).toBe('a from the site')
      expect(titlesOf(0)).toEqual(['Pull a'])
      expect(outputsOf(0)).toEqual(['Pulled: a'])
      expect(baselines).toEqual([['form', new Set(['a']), '', undefined]])
      expect(logs).toEqual(['committed res', 'Pulled 1 item'])
    })

    it('leaves the baseline to the caller when asked to', async () => {
      commitAll()

      await pullDirectory(context(), dir, [{name: 'a'}], options({deferLastSeen: true}))

      expect(logs).toEqual(['Pulled 1 item'])
    })

    it('creates the directory only when there is an item, unless told to', async () => {
      commitAll()
      const nothing = options({files: () => []})

      await pullDirectory(context(), dir, [], nothing)
      expect(existsSync(dir)).toBe(false)
      await pullDirectory(context(), dir, [{name: 'a'}], nothing)
      expect(existsSync(dir)).toBe(true)

      rmSync(dir, {recursive: true})
      await pullDirectory(context(), dir, [], options({alwaysCreateDir: true}))
      expect(existsSync(dir)).toBe(true)
    })

    it('says which files it keeps as not on the site yet', async () => {
      write('mine.json', '{}')
      write('other.json', '{}')
      commitAll()

      await pullDirectory(context(), dir, [{name: 'a'}], options())

      expect(logs[0]).toBe('Kept 2 local files not on the site yet: mine.json, other.json')
    })

    it('writes nothing in the first pass of lps pull, but says what it would keep and remove', async () => {
      write('gone.json', '{}')
      write('edited.json', '{}')
      commitAll()
      write('edited.json', '{"mine": true}')
      await writeLastSeen(root, 'form', 'test', {keys: ['a', 'edited', 'gone']})

      const result = await pullDirectory(context({planOnly: true}), dir, [{name: 'a'}], options())

      expect(result).toEqual({kept: ['edited.json'], orphans: ['gone.json']})
      expect(read('a.json')).toBeUndefined()
      expect(baselines).toEqual([])
    })

    it('writes and removes the files outside the item list', async () => {
      write('old.txt', 'x')
      write('vanished.txt', 'x')
      commitAll()
      const extraFiles = async () => [
        {content: bytes('locations'), path: 'locations.txt'},
        {content: null, path: 'old.txt'},
        {content: null, path: 'vanished.txt'},
      ]
      // Deleted by someone else between the plan and its removal.
      const title = ({name}: Item) => {
        rmSync(join(dir, 'vanished.txt'), {force: true})
        return name
      }

      await pullDirectory(context(), dir, [{name: 'a'}], options({extraFiles, title}))

      expect(read('locations.txt')).toBe('locations')
      expect(read('old.txt')).toBeUndefined()
    })
  })

  describe('pullFiles()', () => {
    it('writes nothing on a dry run, even when it is given the files', async () => {
      const plan = await pullFiles(context({dryRun: true}), dir, {files: [{content: bytes('x'), path: 'a.txt'}]})

      expect(plan.changes).toHaveLength(1)
      expect(read('a.txt')).toBeUndefined()
    })

    it('writes nothing in the first pass of lps pull', async () => {
      await pullFiles(context({planOnly: true}), dir, {files: [{content: bytes('x'), path: 'a.txt'}]})

      expect(read('a.txt')).toBeUndefined()
    })

    it.each<[string, FilesPull]>([
      ['a file', {files: [{content: bytes('x'), path: 'ok.txt'}, {content: bytes('x'), path: '../evil.txt'}]}],
      ['a file it only looks at', {files: undefined, only: ['../evil.txt']}],
    ])('refuses %s outside the directory before writing anything', async (_name, pull) => {
      await expect(pullFiles(context(), dir, pull)).rejects.toThrow('Refusing the file name "../evil.txt"')

      expect(existsSync(dir)).toBe(false)
    })

    it('replaces the given folders as a whole, and only them', async () => {
      for (const folder of ['card', 'card-old', 'quiz', 'hero']) write(`${folder}/stale.txt`, 'x')
      commitAll()

      const plan = await pullFiles(context(), dir, {files: [{content: bytes('new'), path: 'card/new.txt'}], replace: ['card', 'quiz']})

      expect(plan.removals.toSorted((a, b) => a.localeCompare(b))).toEqual(['card/stale.txt', 'quiz/stale.txt'])
      expect(['card', 'card-old', 'quiz', 'hero'].map((folder) => read(`${folder}/stale.txt`))).toEqual([undefined, 'x', undefined, 'x'])
      expect(read('card/new.txt')).toBe('new')
    })

    it('writes through a link, except in a replaced folder, where the link is replaced', async () => {
      for (const name of ['shared-a', 'shared-b']) writeFileSync(join(root, name), 'shared')
      for (const folder of ['card', 'quiz', 'other']) mkdirSync(join(dir, folder), {recursive: true})
      symlinkSync(join(root, 'shared-a'), join(dir, 'card/style.css'))
      symlinkSync(join(root, 'shared-b'), join(dir, 'other/style.css'))
      commitAll()

      await pullFiles(context(), dir, {files: ['card', 'other'].map((folder) => ({content: bytes('new'), path: `${folder}/style.css`})), replace: ['card', 'quiz']})

      expect(read('card/style.css')).toBe('new')
      expect(readFileSync(join(root, 'shared-a'), 'utf8')).toBe('shared')
      expect(readFileSync(join(root, 'shared-b'), 'utf8')).toBe('new')
    })

    it('reads a deferred file only when it changes, one at a time', async () => {
      write('same.js', 'same')
      write('edited.js', 'old')
      write('stale.js', 'x')
      commitAll()
      let reading = 0
      let most = 0
      const reads: string[] = []
      const deferred = (path: string, content: string) => ({
        path,
        async read() {
          reads.push(path)
          reading++
          most = Math.max(most, reading)
          await later()
          reading--
          // Deleted by someone else between the plan and its removal.
          rmSync(join(dir, 'stale.js'), {force: true})
          return bytes(content)
        },
        sha256: createHash('sha256').update(content).digest('hex'),
      })

      await pullFiles(context(), dir, {files: [deferred('same.js', 'same'), deferred('edited.js', 'new'), deferred('created.js', 'new'), {content: null, path: 'stale.js'}]})

      expect(reads).toEqual(['edited.js', 'created.js'])
      expect(most).toBe(1)
      expect(['same.js', 'edited.js', 'created.js'].map((path) => read(path))).toEqual(['same', 'new', 'new'])
    })

    describe('in a Git repository', () => {
      beforeEach(() => {
        write('a.txt', 'old')
        write('b.txt', 'old')
        commitAll()
        write('a.txt', 'mine')
        write('b.txt', 'mine')
      })

      const site = (...paths: string[]) => paths.map((path) => ({content: bytes('site'), path}))

      it('refuses to change uncommitted files, and writes none', async () => {
        await expect(pullFiles(context(), dir, {files: site('a.txt', 'b.txt', 'c.txt')})).rejects.toThrow(
          'Refusing to pull over 2 files with uncommitted changes: res/a.txt, res/b.txt. Nothing was changed. Commit or stash them, or pass --overwrite to replace them.',
        )
        expect([read('a.txt'), read('c.txt')]).toEqual(['mine', undefined])
      })

      it('replaces them with --overwrite', async () => {
        await pullFiles(context({overwrite: true}), dir, {files: site('a.txt')})

        expect(read('a.txt')).toBe('site')
      })

      it('lists on a dry run the uncommitted files, among the ones it is about', async () => {
        await pullFiles(context({dryRun: true}), dir, {files: undefined})
        await pullFiles(context({dryRun: true}), dir, {files: undefined, only: ['b.txt']})
        await pullFiles(context({dryRun: true, overwrite: true}), dir, {files: undefined})

        const refused = 'The pull is refused if it would change them. Commit or stash them, or pass --overwrite.'
        expect(logs).toEqual([
          `[dry-run] 2 files with uncommitted changes: res/a.txt, res/b.txt. ${refused}`,
          `[dry-run] 1 file with uncommitted changes: res/b.txt. ${refused}`,
        ])
      })

      it('says nothing about them outside a dry run', async () => {
        await pullFiles(context(), dir, {files: site('c.txt')})

        expect(logs).toEqual([])
      })

      it('says why it keeps an orphan', async () => {
        await writeLastSeen(root, 'option', 'test', {keys: ['a']})
        const orphans = {keep: new Set<string>(), keyed: [{file: 'a.txt', key: 'a'}], resource: 'option'}

        await pullFiles(context(), dir, {files: [], orphans})
        await pullFiles(context({dryRun: true}), dir, {files: undefined, only: ['c.txt', 'a.txt'], orphans})

        expect(logs.slice(0, 2)).toEqual([
          'Kept a.txt: uncommitted local changes, run with --overwrite to remove it.',
          '[dry-run] Would keep a.txt: uncommitted local changes, run with --overwrite to remove it.',
        ])
      })

      // The directory was deleted, uncommitted: Git still names its files by real path.
      it('protects the files of a deleted directory reached through a link', async () => {
        rmSync(dir, {recursive: true})
        const linked = `${root}-link`
        symlinkSync(root, linked, 'junction')
        try {
          await expect(pullFiles(context(), join(linked, 'res'), {files: site('a.txt')})).rejects.toThrow('Refusing to pull over 1 file with uncommitted changes: res/a.txt.')
        } finally {
          rmSync(linked, {force: true})
        }
      })

      it('still protects them when no real path can be read', async () => {
        disk.realpathFails = true

        await expect(pullFiles(context(), dir, {files: site('a.txt')})).rejects.toThrow('Refusing to pull over 1 file with uncommitted changes: res/a.txt.')
      })
    })

    describe('outside a Git repository', () => {
      const shown = (path: string): string => relative(process.cwd(), join(dir, path))

      beforeEach(() => {
        write('a.txt', 'mine')
        write('b.txt', 'mine')
      })

      it('refuses to change any existing file', async () => {
        const files = ['a.txt', 'b.txt', 'c.txt'].map((path) => ({content: bytes('site'), path}))

        await expect(pullFiles(context(), dir, {files})).rejects.toThrow(
          `Not in a Git repository (or git is missing), so nothing can bring back what a pull overwrites or deletes. Refusing to pull over 2 existing files: ${shown('a.txt')}, ${shown('b.txt')}. Nothing was changed. ` +
            'Pass --overwrite to replace them (outside Git, every pull that brings a change needs it), or run `git init` to get an undo.',
        )
        expect([read('a.txt'), read('c.txt')]).toEqual(['mine', undefined])
      })

      it('lists on a dry run the existing files, among the ones it is about', async () => {
        await pullFiles(context({dryRun: true}), dir, {files: undefined})
        await pullFiles(context({dryRun: true}), dir, {files: undefined, only: ['b.txt', 'c.txt']})

        const refused = 'The pull is refused if it would change or delete them. Pass --overwrite to replace them.'
        expect(logs).toEqual([
          `[dry-run] Not in a Git repository (or git is missing): 2 existing files ${shown('a.txt')}, ${shown('b.txt')}. ${refused}`,
          `[dry-run] Not in a Git repository (or git is missing): 1 existing file ${shown('b.txt')}. ${refused}`,
        ])
      })

      it('says why it keeps an orphan', async () => {
        await writeLastSeen(root, 'option', 'test', {keys: ['a']})

        await pullFiles(context(), dir, {files: [], orphans: {keep: new Set(), keyed: [{file: 'a.txt', key: 'a'}], resource: 'option'}})

        expect(logs).toEqual(['Kept a.txt: not in a Git repository (or git is missing), run with --overwrite to remove it.'])
      })
    })
  })

  it('refuses through the caller, in its own words', () => {
    const refuse = (message: string): never => {
      throw new Error(`refused: ${message}`)
    }

    const plan = {changes: [], guarded: undefined, kept: [], orphanKeys: new Set<string>(), orphans: [], refused: undefined, removals: [], seenKeys: new Set<string>(), unpushed: []}
    expect(() => {
      refuseOrGoOn({refuse}, plan)
    }).not.toThrow()
    expect(() => {
      refuseOrGoOn({refuse}, {...plan, refused: {flag: '--overwrite', names: ['a'], outsideGit: false}})
    }).toThrow('refused: Refusing to pull over 1 file')
  })

  describe('removeOrphanedFiles()', () => {
    const wording = {noun: 'local block', reason: 'no longer on WordPress'}

    beforeEach(() => {
      write('card/block.json', '{}')
      write('quiz/block.json', '{}')
    })

    it('asks in a terminal, yes by default, then removes the folders, one already gone included', async () => {
      prompt.interactive = true
      prompt.confirm.mockImplementation(async () => {
        rmSync(join(dir, 'quiz'), {recursive: true})
        return true
      })

      expect(await removeOrphanedFiles(context(), dir, ['card', 'quiz'], wording)).toBe(true)

      expect(prompt.confirm).toHaveBeenCalledWith({default: true, message: 'Remove 2 local blocks no longer on WordPress: card, quiz?'})
      expect(existsSync(join(dir, 'card'))).toBe(false)
      expect(logs).toEqual(['Removed 2 local blocks no longer on WordPress: card, quiz'])
    })

    it('keeps them when declined', async () => {
      prompt.interactive = true
      prompt.confirm.mockResolvedValue(false)

      expect(await removeOrphanedFiles(context(), dir, ['card'], wording)).toBe(false)

      expect(read('card/block.json')).toBe('{}')
      expect(logs).toEqual(['Kept 1 local block no longer on WordPress: card'])
    })

    it('removes them with a warning outside a terminal, without one with --yes', async () => {
      expect(await removeOrphanedFiles(context(), dir, ['card'], wording)).toBe(true)
      expect(await removeOrphanedFiles(context({yes: true}), dir, ['quiz'], wording)).toBe(true)

      expect(logs).toEqual(['warning: Removed 1 local block no longer on WordPress: card', 'Removed 1 local block no longer on WordPress: quiz'])
      expect(existsSync(join(dir, 'quiz'))).toBe(false)
    })

    it('does nothing with no orphan, or in the first pass of lps pull', async () => {
      expect(await removeOrphanedFiles(context(), dir, [], wording)).toBe(true)
      expect(await removeOrphanedFiles(context({planOnly: true}), dir, ['card'], wording)).toBe(true)

      expect(read('card/block.json')).toBe('{}')
      expect(logs).toEqual([])
    })
  })
})
