import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {listSnapshots} from '../../../../src/adapters/state/snapshot-store.js'
import Diff from '../../../../src/commands/theme/child/diff.js'
import Push from '../../../../src/commands/theme/child/push.js'
import Rollback from '../../../../src/commands/theme/child/rollback.js'
import {type LoopressCommand} from '../../../../src/core/base.js'
import {type DiffJson} from '../../../../src/core/diff-command.js'
import {type ChildTheme} from '../../../../src/resources/child-theme/format.js'
import {compareOutsideFiles, withoutUnreadable} from '../../../../src/resources/child-theme/outside-changes.js'
import {ChildThemeSite} from '../../../helpers/child-theme-site.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../../../helpers/oclif.js'
import {makeEnv} from '../../../helpers/project-fixtures.js'

vi.mock('../../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => false}))

const FUNCTIONS = '<?php // by hand'

// The child theme's folder, changed by hand on the server between two pushes.
describe('theme child, files changed on the server', () => {
  let dir: string
  let site: ChildThemeSite

  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(dir, 'theme', path)), {recursive: true})
    writeFileSync(join(dir, 'theme', path), content)
  }

  async function run(Command: unknown, internals: Record<string, unknown> = {}) {
    const cmd = new (Command as new (argv: string[], config: typeof fakeOclifConfig) => LoopressCommand)([], fakeOclifConfig)
    const {log, warn} = silenceLogs(cmd)
    Object.assign(cmd, {
      dryRun: false,
      localConfig: {rootDir: dir},
      async recordDeployment() {/* no cloud */},
      async reportPushToSite() {/* no push log */},
      siteConfig: makeEnv('staging', 'https://acme.com'),
      wpClient: site.client,
      yes: true,
      ...internals,
    })
    const lines = (spy: typeof log): string => spy.mock.calls.map(([line]) => String(line)).join('\n')
    let error = ''
    let result: unknown
    try {
      result = await cmd.run()
    } catch (error_) {
      error = (error_ as Error).message
    }

    return {error, result, log: lines(log), warnings: lines(warn as unknown as typeof log)}
  }

  const snapshots = async () => listSnapshots(dir, 'theme-template', 'staging')

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lps-child-outside-'))
    resetFakeOclifConfig()
    site = new ChildThemeSite()
    write('templates/single.html', '<p>v1</p>')
    write('css/style.css', '.a{color:red}')
    await run(Push)
    site.puts = []
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
    process.exitCode = undefined
  })

  it('stops before any write, naming each added, edited and deleted file', async () => {
    write('parts/header.html', '<p>new</p>')
    site.files['functions.php'] = FUNCTIONS
    site.files['templates/single.html'] = '<p>ftp</p>'
    delete site.files['theme.json']

    const push = await run(Push)

    expect(push.error).toContain('changed on https://acme.com outside Loopress since the last push, this push would undo: functions.php (added), templates/single.html (edited), theme.json (deleted)')
    expect(site.puts).toEqual([])
    expect(await snapshots()).toHaveLength(1)
  })

  it('stops even when the project itself did not change', async () => {
    site.files['functions.php'] = FUNCTIONS

    expect((await run(Push)).error).toContain('functions.php (added)')
  })

  it('names them on a dry run, with --overwrite too', async () => {
    site.files['functions.php'] = FUNCTIONS

    const dry = await run(Push, {dryRun: true})
    expect(dry.warnings).toContain('this push would undo: functions.php (added)')
    expect(dry.result).toMatchObject({outsideChanges: [{path: 'functions.php', status: 'added'}], status: 'dry-run'})

    const overwrite = await run(Push, {dryRun: true, overwrite: true})
    expect(overwrite.log).toContain('[dry-run] Would undo what changed on the server since the last push: functions.php (added)')
    expect(site.puts).toEqual([])
  })

  it('goes on with --overwrite, and the rollback puts every file back, for the next push to stop on again', async () => {
    write('templates/single.html', '<p>v2</p>')
    site.files['functions.php'] = FUNCTIONS
    site.files['templates/single.html'] = '<p>ftp</p>'
    site.files['templates/By Hand.html'] = '<p>by hand</p>'
    site.files['style.css'] += '.ftp{}'
    const before = structuredClone(site.files)

    const push = await run(Push, {overwrite: true})
    expect(push.error).toBe('')
    expect(push.log).toContain('Undoing what changed on the server since the last push: ')
    expect(new Set(Object.keys(site.files))).toEqual(new Set(['style.css', 'templates/single.html', 'theme.json']))

    const put = vi.spyOn(site.client, 'put')
    const rollback = await run(Rollback)
    expect(put).toHaveBeenCalledWith(expect.anything(), expect.anything(), {retry: {limit: 0}})
    expect(rollback.error).toBe('')
    expect(rollback.warnings).toBe('')
    expect(site.files).toEqual(before)

    const next = await run(Push)
    expect(next.error).toContain('functions.php (added)')
    expect(next.error).toContain('templates/single.html (edited)')
  })

  it('stops the rollback on a file added since the push, whatever its name', async () => {
    write('templates/single.html', '<p>v2</p>')
    await run(Push)
    site.files = {...site.files, constructor: 'by hand'}

    expect((await run(Rollback)).error).not.toBe('')
    expect(site.files.constructor).toBe('by hand')
  })

  it('refuses even with --overwrite when a file cannot be saved, or the snapshot cannot be written', async () => {
    site.files['functions.php'] = FUNCTIONS
    site.unreadable.add('functions.php')
    expect((await run(Push, {overwrite: true})).error).toContain('cannot be saved for a rollback, so nothing was pushed: functions.php')

    site.unreadable.clear()
    rmSync(join(dir, '.loopress'), {recursive: true})
    writeFileSync(join(dir, '.loopress'), 'a file where the directory should be')
    expect((await run(Push, {overwrite: true})).error).toContain('Could not save the undo point of this push')

    expect(site.puts).toEqual([])
    expect(site.files['functions.php']).toBe(FUNCTIONS)
  })

  it('refuses even with --overwrite when the rollback would not fit in one request', async () => {
    site.files['functions.php'] = FUNCTIONS
    site.maxTotalBytes = 30

    expect((await run(Push, {overwrite: true})).error).toContain('over the 30 byte limit of the site (loopress_max_files_total_bytes filter), so nothing was pushed')
    expect(site.puts).toEqual([])
  })

  it('refuses even with --overwrite when the rollback would send a file over the limit per file', async () => {
    site.files['functions.php'] = FUNCTIONS
    site.maxFileBytes = FUNCTIONS.length - 1

    expect((await run(Push, {overwrite: true})).error).toContain(`would send functions.php, ${FUNCTIONS.length} bytes, over the ${FUNCTIONS.length - 1} byte limit per file`)
    expect(site.puts).toEqual([])
  })

  it.each([
    ['maxTotalBytes', 'over the 10 byte limit of the site (loopress_max_files_total_bytes filter): raise that filter before you roll back'],
    ['maxFileBytes', 'over the 10 byte limit per file of the site (loopress_max_file_bytes filter): raise that filter before you roll back'],
  ] as const)('warns, and pushes, when only a lowered %s stops the rollback', async (limit, warning) => {
    site[limit] = 10
    write('templates/single.html', 'v2')

    const push = await run(Push)

    expect(push.error).toBe('')
    expect(push.warnings).toContain(warning)
    expect(site.files['templates/single.html']).toBe('v2')
  })

  it('stops on markup read before an edit on the first push after the plugin update too', async () => {
    const read = site.client.get
    site.legacy = 'no-record'
    site.files['templates/single.html'] = '<p>ftp</p>'
    vi.spyOn(site.client, 'get').mockImplementation(async (path) => {
      const child = (await read(path)) as ChildTheme
      return {...child, templates: [{html: '<p>v1</p>', slug: 'single'}]}
    })

    expect((await run(Push)).error).toContain('templates/single.html (edited)')
    expect(site.puts).toEqual([])
  })

  it('does not take markup read before an edit for what the site holds', async () => {
    const read = site.client.get
    site.files['templates/single.html'] = '<p>ftp</p>'
    // The markup was read before that edit, the hashes after it.
    vi.spyOn(site.client, 'get').mockImplementation(async (path) => {
      const child = (await read(path)) as ChildTheme
      return {...child, templates: [{html: '<p>v1</p>', slug: 'single'}]}
    })

    expect((await run(Push)).error).toContain('templates/single.html (edited)')
    expect(site.puts).toEqual([])
  })

  it('keeps no undo point when the site refuses because a file changed since the read', async () => {
    write('templates/single.html', '<p>v2</p>')
    site.beforePut = () => { site.files['functions.php'] = FUNCTIONS }

    expect((await run(Push)).error).toContain('changed on the server while this push ran')

    expect(site.files['templates/single.html']).toBe('<p>v1</p>')
    expect(await snapshots()).toHaveLength(1)
  })

  it('does not stop on an edit the project already holds, and records it', async () => {
    site.files['templates/single.html'] = '<p>ftp</p>'
    write('templates/single.html', '<p>ftp</p>')

    const push = await run(Push)
    expect(push.error).toBe('')
    expect(push.log).toContain('already up to date')
    expect(await snapshots()).toHaveLength(1)

    write('templates/single.html', '<p>v2</p>')
    expect((await run(Push)).error).toBe('')
    expect(site.files['templates/single.html']).toBe('<p>v2</p>')
  })

  it('does not stop on a deleted file the project no longer has', async () => {
    rmSync(join(dir, 'theme/templates/single.html'))
    delete site.files['templates/single.html']

    expect((await run(Push)).error).toBe('')
  })

  it('warns that an older plugin reports nothing, and pushes', async () => {
    write('templates/single.html', '<p>v2</p>')
    site.legacy = 'old-plugin'

    const push = await run(Push)

    expect(push.error).toBe('')
    expect(push.warnings).toContain('https://acme.com runs a Loopress plugin that does not report every file of the child theme')
    expect(site.puts[0]).not.toHaveProperty('expectedFiles')
  })

  it('stops on a file Loopress did not write on the first push after the plugin update', async () => {
    write('templates/single.html', '<p>v2</p>')
    site.legacy = 'no-record'
    site.files['functions.php'] = FUNCTIONS

    const push = await run(Push)
    expect(push.error).toContain('functions.php (added)')
    expect(push.warnings).toContain('cannot be told from your own changes: templates/single')
    expect(site.puts).toEqual([])

    delete site.files['functions.php']
    expect((await run(Push)).error).toBe('')
    site.files['templates/single.html'] = '<p>ftp</p>'
    expect((await run(Push)).error).toContain('templates/single.html (edited)')
  })

  it('records the hashes on the first push after the plugin update even with nothing to push', async () => {
    site.legacy = 'no-record'

    const push = await run(Push)

    expect(push.warnings).toBe('')
    expect(push.log).toContain('already up to date')
    expect(site.puts).toHaveLength(1)
    expect(await snapshots()).toHaveLength(1)
    await run(Push)
    expect(site.puts).toHaveLength(1)
  })

  it('never takes a template it cannot read for an unchanged one', async () => {
    write('templates/single.html', '')
    await run(Push)
    site.files['templates/single.html'] = ''
    const describeSite = site.client.get
    site.client.get = async (path: string) => {
      const child = (await describeSite(path)) as ChildTheme
      return {...child, files: {...child.files, 'templates/single.html': 'unreadable'}, outsideChanges: [{path: 'templates/single.html', status: 'edited'}]}
    }

    site.puts = []
    const push = await run(Push)

    expect(push.error).toContain('templates/single.html (edited)')
    expect(site.puts).toEqual([])
  })

  describe('diff', () => {
    it('lists them, templates under their own section', async () => {
      site.files['functions.php'] = FUNCTIONS
      site.files['templates/single.html'] = '<p>ftp</p>'
      site.files['theme.json'] = '{"version":3}'
      delete site.files['style.css']

      const {resources} = (await run(Diff)).result as DiffJson

      expect(resources.template?.changed.map((change) => change.id)).toEqual(['single'])
      expect(resources['child-theme-files']).toMatchObject({added: ['style.css'], changed: [{id: 'theme.json'}], removed: ['functions.php']})
      expect(process.exitCode).toBe(1)
    })

    it('is in sync right after a push', async () => {
      expect((await run(Diff)).log).toContain('Everything is in sync.')
    })

    it('does not count a file the site cannot read as drift, and says so', async () => {
      site.unreadable.add('theme.json')

      const diff = await run(Diff)

      expect(diff.warnings).toContain('cannot be read, so they are not compared: theme.json')
      expect(diff.log).not.toContain('Child theme files changed on the server  in sync')
      expect(diff.log).toContain('No drift found in what could be compared.')
      expect(diff.result).toMatchObject({drift: false, resources: {'child-theme-files': {changed: [], removed: [], unchecked: true}}})
      expect(process.exitCode).toBeUndefined()
    })

    it('still reports the other files, and an unreadable file added on the server', async () => {
      site.files['functions.php'] = FUNCTIONS
      site.files['theme.json'] = '{"version":3}'
      site.unreadable.add('functions.php')

      const {resources} = (await run(Diff)).result as DiffJson

      expect(resources['child-theme-files']).toMatchObject({changed: [{id: 'theme.json'}], removed: ['functions.php']})
      expect(process.exitCode).toBe(1)
    })

    it('never says in sync with an older plugin', async () => {
      site.legacy = 'old-plugin'

      const diff = await run(Diff)

      expect(diff.warnings).toContain('does not report every file of the child theme')
      expect(diff.log).not.toContain('in sync.')
      expect(diff.log).toContain('No drift found in what could be compared.')
      expect(diff.result).toMatchObject({resources: {'child-theme-files': {status: 'skipped'}}})
      expect(process.exitCode).toBeUndefined()
    })

    it('never says in sync, nor clean, when the last push recorded no hashes', async () => {
      site.legacy = 'no-record'

      const diff = await run(Diff)

      expect(diff.warnings).toContain('recorded no file hashes')
      expect(diff.log).not.toContain('in sync.')
      expect(diff.result).toMatchObject({resources: {'child-theme-files': {unchecked: true}}})
    })
  })
})

describe('compareOutsideFiles', () => {
  const child = (files: Record<string, string>): ChildTheme =>
    ({files, outsideChanges: Object.keys(files).map((path) => ({path, status: 'added'}))}) as unknown as ChildTheme

  it.each([['unreadable'], ['a hash']])('leaves out a file one environment cannot read, the other holding %s', (other) => {
    const compared = withoutUnreadable(compareOutsideFiles(child({'a.php': 'one', 'inc.php': 'unreadable'}), child({'a.php': 'two', 'inc.php': other})))

    expect(compared).toEqual({left: new Map([['a.php', {sha256: 'one'}]]), right: new Map([['a.php', {sha256: 'two'}]]), unreadable: ['inc.php']})
  })

  it('sees a file only one environment has, whatever its name', () => {
    expect(compareOutsideFiles(child({constructor: 'one'}), child({}))).toEqual({left: new Map([['constructor', {sha256: 'one'}]]), right: new Map()})
  })

  it('leaves out every file under a folder one environment cannot read', () => {
    const compared = withoutUnreadable(compareOutsideFiles(child({inc: 'unreadable'}), child({'inc/a.php': 'one', 'include.php': 'two'})))

    expect(compared).toEqual({left: new Map(), right: new Map([['include.php', {sha256: 'two'}]]), unreadable: ['inc']})
  })

  it('finds no difference for a file only one environment changed back to what the other holds', () => {
    const site = (outsideChanges: ChildTheme['outsideChanges']) => ({files: {'style.css': 'same'}, outsideChanges}) as unknown as ChildTheme
    const {left, right} = compareOutsideFiles(site([{path: 'style.css', status: 'edited'}]), site([]))

    expect(left).toEqual(right)
    expect(left.size).toBe(1)
  })
})
