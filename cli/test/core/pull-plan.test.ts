import {Buffer} from 'node:buffer'
import {describe, expect, it} from 'vitest'

import {planPull, type PullPlanInput} from '../../src/core/pull-plan.js'

const NEW = Buffer.from('new')
const V2 = Buffer.from('v2')
const SAME = Buffer.from('same')
const V1 = Buffer.from('v1')
const EMPTY_JSON = Buffer.from('{}')
const SITE = Buffer.from('site')
const MINE = Buffer.from('mine')
const OLD = Buffer.from('old')
const X = Buffer.from('x')
const A = Buffer.from('a')

function input(overrides: Partial<PullPlanInput> = {}): PullPlanInput {
  return {
    files: [],
    git: {dirty: new Map(), status: 'repo'},
    keep: new Set(),
    keyed: [],
    onDisk: new Map(),
    scope: '',
    seen: new Set(),
    ...overrides,
  }
}

describe('planPull', () => {
  it('creates a missing file, changes a different one, leaves an identical one alone', () => {
    const plan = planPull(input({
      files: [{content: NEW, path: 'a.json'}, {content: V2, path: 'b.json'}, {content: SAME, path: 'c.json'}],
      onDisk: new Map([['b.json', V1], ['c.json', SAME]]),
    }))

    expect(plan.changes.map(({path, status}) => [path, status])).toEqual([['a.json', 'create'], ['b.json', 'change']])
    expect(plan.refused).toBeUndefined()
  })

  it('removes a file that must not exist only when it does', () => {
    const plan = planPull(input({
      files: [{content: null, path: 'gone.json'}, {content: null, path: 'never.json'}],
      onDisk: new Map([['gone.json', EMPTY_JSON]]),
    }))

    expect(plan.removals).toEqual(['gone.json'])
  })

  it('deletes a file the site held and no longer does, keeps and lists one it never had', () => {
    const plan = planPull(input({
      keep: new Set(['kept']),
      keyed: [{file: 'kept.json', key: 'kept'}, {file: 'gone.json', key: 'gone'}, {file: 'local.json', key: 'local'}],
      scope: 'menu/',
      seen: new Set(['menu/gone', 'menu/kept']),
    }))

    expect(plan.orphans).toEqual(['gone.json'])
    expect(plan.unpushed).toEqual(['local.json'])
    expect([...plan.seenKeys]).toEqual(['menu/kept'])
  })

  it('deletes nothing when nothing was recorded', () => {
    const plan = planPull(input({keyed: [{file: 'a.json', key: 'a'}]}))

    expect(plan.orphans).toEqual([])
    expect(plan.unpushed).toEqual(['a.json'])
  })

  // #529: a pull never changes an uncommitted file.
  it('refuses an uncommitted file it would change or delete, with the flag that accepts it', () => {
    const plan = planPull(input({
      files: [{content: SITE, path: 'a.json'}],
      git: {dirty: new Map([['a.json', 'options/a.json'], ['gone.json', 'options/gone.json']]), status: 'repo'},
      keyed: [{file: 'gone.json', key: 'gone'}],
      onDisk: new Map([['a.json', MINE], ['gone.json', EMPTY_JSON]]),
      seen: new Set(['gone']),
    }))

    expect(plan.refused).toEqual({flag: '--overwrite', names: ['options/a.json'], outsideGit: false})
    expect(plan.guarded).toEqual({names: ['options/a.json', 'options/gone.json'], outsideGit: false})
  })

  it('keeps an uncommitted orphan instead of refusing the pull, removes the committed ones', () => {
    const plan = planPull(input({
      git: {dirty: new Map([['mine.json', 'options/mine.json']]), status: 'repo'},
      keyed: [{file: 'mine.json', key: 'mine'}, {file: 'gone.json', key: 'gone'}],
      seen: new Set(['gone', 'mine']),
    }))

    expect(plan.refused).toBeUndefined()
    expect(plan.kept).toEqual(['mine.json'])
    expect(plan.orphans).toEqual(['gone.json'])
    expect([...plan.seenKeys]).toEqual(['mine'])
  })

  it('keeps every orphan outside Git, removes it with --overwrite', () => {
    const base = {keyed: [{file: 'gone.json', key: 'gone'}], seen: new Set(['gone'])}
    const outside = planPull(input({...base, git: {names: new Map([['gone.json', 'options/gone.json']]), status: 'none'}}))
    const overwritten = planPull(input({...base, git: undefined}))

    expect(outside.refused).toBeUndefined()
    expect(outside.kept).toEqual(['gone.json'])
    expect(outside.orphans).toEqual([])
    expect(overwritten.kept).toEqual([])
    expect(overwritten.orphans).toEqual(['gone.json'])
  })

  // An option file is an orphan only when the site had its key at the last pull (last-seen).
  it('lists a tracked option the site never had as unpushed, never as an orphan', () => {
    const plan = planPull(input({
      keep: new Set(['blogname']),
      keyed: [{file: 'blogname.json', key: 'blogname'}, {file: 'my_plugin.json', key: 'my_plugin'}, {file: 'old.json', key: 'old'}],
      seen: new Set(['blogname', 'old']),
    }))

    expect(plan.orphans).toEqual(['old.json'])
    expect(plan.unpushed).toEqual(['my_plugin.json'])
  })

  it('plans files at the project root, outside any directory', () => {
    const plan = planPull(input({
      files: [{content: V2, path: 'composer.json'}, {content: SAME, path: 'composer.lock'}],
      git: {dirty: new Map([['composer.lock', 'composer.lock']]), status: 'repo'},
      onDisk: new Map([['composer.json', V1], ['composer.lock', SAME]]),
    }))

    expect(plan.changes.map(({path}) => path)).toEqual(['composer.json'])
    expect(plan.refused).toBeUndefined()
    expect(plan.orphans).toEqual([])
  })

  // #625: only the files the pull changes are refused.
  it('lets an uncommitted file through when the pull leaves it as it is', () => {
    const plan = planPull(input({
      files: [{content: SAME, path: 'a.json'}, {content: SITE, path: 'b.json'}],
      git: {dirty: new Map([['a.json', 'a.json'], ['c.json', 'c.json']]), status: 'repo'},
      onDisk: new Map([['a.json', SAME], ['b.json', OLD], ['c.json', MINE]]),
    }))

    expect(plan.refused).toBeUndefined()
    expect(plan.guarded?.names).toEqual(['a.json', 'c.json'])
  })

  it('protects every existing file outside Git, never a file it creates', () => {
    const git: PullPlanInput['git'] = {names: new Map([['a.json', 'dir/a.json']]), status: 'none'}
    const created = planPull(input({files: [{content: X, path: 'b.json'}], git, onDisk: new Map([['a.json', A]])}))
    const changed = planPull(input({files: [{content: X, path: 'a.json'}], git, onDisk: new Map([['a.json', A]])}))

    expect(created.refused).toBeUndefined()
    expect(changed.refused).toEqual({flag: '--overwrite', names: ['dir/a.json'], outsideGit: true})
  })

  it('refuses and guards nothing with --overwrite', () => {
    const plan = planPull(input({
      files: [{content: SITE, path: 'a.json'}],
      git: undefined,
      onDisk: new Map([['a.json', MINE]]),
    }))

    expect(plan.refused).toBeUndefined()
    expect(plan.guarded).toBeUndefined()
    expect(plan.changes).toHaveLength(1)
  })

  it('compares a file read on demand by its hash', () => {
    const read = async () => NEW
    const files = ['new', 'same', 'edited'].map((path) => ({path, read, sha256: 'site'}))

    const onDiskSha256 = new Map([['edited', 'local'], ['same', 'site']])
    const known = planPull(input({files, onDiskSha256}))
    const unknown = planPull(input({files: files.slice(0, 1)}))

    expect(known.changes).toEqual([
      {path: 'new', read, status: 'create'},
      {path: 'edited', read, status: 'change'},
    ])
    expect(unknown.changes).toEqual([{path: 'new', read, status: 'create'}])
  })

  it('gives the recorded keys of the orphans only, with their scope', () => {
    const plan = planPull(input({
      keep: new Set(['here']),
      keyed: [{file: 'gone.json', key: 'gone'}, {file: 'here.json', key: 'here'}],
      scope: 'menu/',
      seen: new Set(['menu/gone', 'menu/here']),
    }))

    expect([...plan.orphanKeys]).toEqual(['menu/gone'])
  })

  it('writes nothing in a dry run, which renders no file', () => {
    const dryRun = input({git: {dirty: new Map([['a.json', 'a.json']]), status: 'repo'}, onDisk: new Map([['a.json', MINE]])})
    delete dryRun.files
    const plan = planPull(dryRun)

    expect(plan.changes).toEqual([])
    expect(plan.refused).toBeUndefined()
    expect(plan.guarded?.names).toEqual(['a.json'])
  })
})
