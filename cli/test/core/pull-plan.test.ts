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
    overwrite: false,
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

    expect(plan.refused).toEqual({flag: '--overwrite', names: ['options/a.json', 'options/gone.json'], outsideGit: false})
    expect(plan.guarded).toEqual({names: ['options/a.json', 'options/gone.json'], outsideGit: false})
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
      git: {dirty: new Map([['a.json', 'a.json']]), status: 'repo'},
      onDisk: new Map([['a.json', MINE]]),
      overwrite: true,
    }))

    expect(plan.refused).toBeUndefined()
    expect(plan.guarded).toBeUndefined()
    expect(plan.changes).toHaveLength(1)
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
