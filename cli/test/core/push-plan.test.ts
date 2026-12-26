import {describe, expect, it} from 'vitest'

import {outsideEdits, planPush, pushLogOverwrites, splitUnchanged, withSiteFingerprints} from '../../src/core/push-plan.js'

const state = (entries: Record<string, unknown>) => new Map(Object.entries(entries))

describe('withSiteFingerprints()', () => {
  const fingerprints = (remote: Record<string, unknown>) => {
    const local = state({a: 'mine', b: 1, c: 1})
    return withSiteFingerprints(planPush({local, overwrite: true, remote: state(remote)}).changes, state(remote))
  }

  it('gives one fingerprint to keys a locale calls equal, whatever their order', () => {
    const composed = '\u{E9}'
    const decomposed = 'e\u{301}'
    expect(fingerprints({a: {[composed]: 1, [decomposed]: 2}, b: 1})).toEqual(fingerprints({a: {[decomposed]: 2, [composed]: 1}, b: 1}))
  })

  it('gives a changed item another fingerprint once the site holds another value, whatever the order of its keys', () => {
    const before = fingerprints({a: {x: 1, y: [1, 2]}, b: 1})
    expect(before).toEqual([
      {id: 'a', site: expect.stringMatching(/^[\da-f]{16}$/u), status: 'changed'},
      {id: 'b', status: 'unchanged'},
      {id: 'c', status: 'created'},
    ])
    expect(fingerprints({a: {y: [1, 2], x: 1}, b: 1})).toEqual(before)
    expect(fingerprints({a: {x: 1, y: [2, 1]}, b: 1})).not.toEqual(before)
  })
})

describe('planPush()', () => {
  it('sorts each local item into created, changed and unchanged, and leaves site-only items alone', () => {
    const plan = planPush({local: state({a: 1, b: 2, c: 3}), overwrite: false, remote: state({b: 2, c: 4, site: 5})})
    expect(plan.changes).toEqual([
      {id: 'a', status: 'created'},
      {id: 'b', status: 'unchanged'},
      {id: 'c', status: 'changed'},
    ])
    expect(plan.refused).toEqual({flag: '--overwrite', ids: []})
  })

  it('removes site-only items when the push mirrors the project', () => {
    expect(planPush({local: state({}), mirror: true, overwrite: false, remote: state({site: 1})}).changes).toEqual([{id: 'site', status: 'removed'}])
  })

  it('plans only the ids the push writes', () => {
    expect(planPush({local: state({a: 1, b: 1}), overwrite: false, remote: state({}), writes: (id) => id === 'b'}).changes).toEqual([{id: 'b', status: 'created'}])
  })

  it('refuses an item changed on the site since the baseline that the push would overwrite, --overwrite accepts it', () => {
    const input = {baseline: state({a: 'pushed'}), local: state({a: 'mine'}), remote: state({a: 'wp-admin'})}
    expect(planPush({...input, overwrite: false}).refused).toEqual({flag: '--overwrite', ids: ['a']})
    expect(planPush({...input, overwrite: true}).refused.ids).toEqual([])
  })

  it('refuses a site-only item added since the baseline that a pruning push would delete, --overwrite accepts it', () => {
    const input = {baseline: state({a: 1}), local: state({a: 1, mine: 1}), prunes: () => true, remote: state({a: 1, teammate: 1})}
    expect(planPush({...input, overwrite: false}).refused.ids).toEqual(['teammate'])
    expect(planPush({...input, overwrite: true}).refused.ids).toEqual([])
  })

  it('refuses nothing without a baseline: the push log decides then', () => {
    expect(planPush({local: state({a: 'mine'}), overwrite: false, remote: state({a: 'wp-admin'})}).refused.ids).toEqual([])
  })
})

describe('outsideEdits()', () => {
  it('ignores an edit the files already hold and an unreadable item', () => {
    const baseline = state({pulled: 1, unreadable: 1})
    const remote = state({pulled: 2, unreadable: undefined})
    expect(outsideEdits(state({pulled: 2, unreadable: 3}), remote, baseline)).toEqual([])
  })

  it('refuses an item deleted on the site that the push would bring back, not one the site never had', () => {
    const local = state({deleted: 1, new: 1, skipped: 1})
    expect(outsideEdits(local, state({}), state({deleted: 1, gone: 1, skipped: 1}), {writes: (id) => id !== 'skipped'})).toEqual(['deleted'])
  })

  it('ignores the ids the push does not write', () => {
    expect(outsideEdits(state({a: 'mine'}), state({a: 'site'}), state({a: 'pushed'}), {writes: () => false})).toEqual([])
  })

  it('refuses a site-only item a pruning push would delete when it appeared or changed since the baseline', () => {
    const prunes = (id: string) => id !== 'excluded'
    const remote = state({added: 1, base: 1, edited: 2, kept: 1, unreadable: undefined})
    // `kept` is pruned as the baseline knew it, `excluded` is not pruned: neither is refused.
    expect(outsideEdits(state({base: 1}), remote, state({base: 1, edited: 1, kept: 1}), {prunes})).toEqual(['added', 'edited', 'unreadable'])
    expect(outsideEdits(state({base: 1}), state({added: 1, base: 1, excluded: 1}), state({base: 1}), {prunes})).toEqual(['added'])
  })

  it('leaves the site-only items to the empty-directory refusal when there is no local item', () => {
    expect(outsideEdits(state({}), state({added: 1}), state({}), {prunes: () => true})).toEqual([])
  })

  it('leaves site-only items alone when the push does not prune', () => {
    expect(outsideEdits(state({base: 1}), state({added: 1, base: 1}), state({base: 1}))).toEqual([])
  })
})

describe('pushLogOverwrites()', () => {
  it('is true only when the push would change an item', () => {
    expect(pushLogOverwrites(state({a: 1}), state({a: 1}))).toBe(false)
    expect(pushLogOverwrites(state({a: 1}), state({a: 2}))).toBe(true)
    expect(pushLogOverwrites(state({a: 1}), state({a: 2}), () => false)).toBe(false)
  })
})

describe('splitUnchanged()', () => {
  it('leaves out the items the plan found unchanged', () => {
    const {changes} = planPush({local: state({a: 1, b: 2}), overwrite: false, remote: state({a: 1})})
    expect(splitUnchanged(['a', 'b'], (id) => id, changes)).toEqual({unchanged: 1, write: ['b']})
  })
})
