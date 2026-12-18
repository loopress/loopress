import {describe, expect, it} from 'vitest'

import {planRollback, type RollbackPlanInput} from '../../src/core/rollback-plan.js'

const state = (entries: Record<string, string>) => new Map(Object.entries(entries))

const drifted = state({a: '3'})
const extra = state({a: '1', b: 'x'})

const input = (overrides: Partial<RollbackPlanInput> = {}): RollbackPlanInput => ({
  current: state({a: '2'}),
  downgrades: [],
  dryRun: false,
  expected: state({a: '2'}),
  force: false,
  interactive: false,
  labels: {expected: 'expected', snapshot: 'snapshot'},
  mirror: false,
  overwrite: false,
  removable: [],
  restore: state({a: '1'}),
  yes: false,
  ...overrides,
})

describe('planRollback', () => {
  it('restores what changed, with no drift and nothing to confirm', () => {
    const plan = planRollback(input())
    expect(plan).toMatchObject({deletions: undefined, downgrades: undefined, drift: undefined, ids: ['a'], kept: [], noop: false, outsideChanges: undefined, remove: []})
  })

  it('is a no-op when the site already matches the snapshot', () => {
    const same = state({a: '1'})
    expect(planRollback(input({current: same, expected: same})).noop).toBe(true)
  })

  it('refuses a change made since the push outside a TTY, even with --yes', () => {
    const plan = planRollback(input({current: drifted, yes: true}))
    expect(plan.drift?.changed.map(({id}) => id)).toEqual(['a'])
    expect(plan.outsideChanges).toEqual({action: 'refuse', flag: '--overwrite'})
  })

  it('asks about it in a TTY, and lets --overwrite or a dry run through', () => {
    expect(planRollback(input({current: drifted, interactive: true})).outsideChanges).toEqual({action: 'confirm'})
    expect(planRollback(input({current: drifted, overwrite: true})).outsideChanges).toBeUndefined()
    expect(planRollback(input({current: drifted, dryRun: true})).outsideChanges).toBeUndefined()
  })

  it('removes only what the push created, and keeps the rest', () => {
    const now = state({a: '1', b: 'x', c: 'y'})
    const plan = planRollback(input({current: now, expected: now, removable: ['b']}))
    expect(plan.remove).toEqual(['b'])
    expect(plan.kept).toEqual(['c'])
    expect(plan.deletions).toEqual({action: 'refuse', flag: '--yes'})
  })

  it('removes everything the snapshot lacks when the push mirrors', () => {
    const plan = planRollback(input({current: extra, expected: extra, interactive: true, mirror: true}))
    expect(plan.remove).toEqual(['b'])
    expect(plan.deletions).toEqual({action: 'confirm'})
    expect(planRollback(input({current: extra, expected: extra, mirror: true, yes: true})).deletions).toBeUndefined()
  })

  it('refuses a downgrade without --force, and only warns with it or on a dry run', () => {
    expect(planRollback(input({downgrades: ['akismet 5.3 to 5.2']})).downgrades).toEqual({action: 'refuse', flag: '--force', names: ['akismet 5.3 to 5.2']})
    expect(planRollback(input({downgrades: ['akismet 5.3 to 5.2'], force: true})).downgrades?.action).toBe('warn')
    expect(planRollback(input({downgrades: ['akismet 5.3 to 5.2'], dryRun: true})).downgrades?.action).toBe('warn')
  })
})
