import {describe, expect, it} from 'vitest'

import {asSiteSpells, expectedAfterCut, isUnfinished, landedWrites, unfinishedTarget} from '../../src/core/unfinished-push.js'
import {optionStateProvider} from '../../src/resources/option/state.js'

type State = Record<string, unknown>
const state = (entries: State) => new Map(Object.entries(entries))
const record = (from: Map<string, unknown>) => Object.fromEntries(from)
const cut = (beforeState: State, planned: State, writes?: string[]) => ({beforeState, unfinished: {planned, ...(writes && {writes})}})
const target = (snapshot: ReturnType<typeof cut>, current: State, removes: (id: string) => boolean = () => false) => {
  const {afterState, beforeState} = unfinishedTarget(snapshot, state(current), removes)
  return {after: record(afterState), before: record(beforeState)}
}

describe('a snapshot whose push did not finish', () => {
  it('is told by its `unfinished` field', () => {
    const snapshot = {afterState: {}, beforeState: {}, createdAt: '', environment: 'staging', resource: 'option'}
    expect(isUnfinished(snapshot)).toBe(false)
    expect(isUnfinished({...snapshot, unfinished: {planned: {}}})).toBe(true)
  })

  it('counts as landed a planned value the site spells another way', () => {
    const planned = {a: {autoload: 'no', value: 2}}
    const snapshot = {afterState: {}, beforeState: {}, createdAt: '', environment: 'staging', resource: 'option', unfinished: {planned}}
    const current = state({a: {autoload: 'off', value: 2}})

    const spelled = asSiteSpells(snapshot, current, optionStateProvider.matchSite)

    expect(record(landedWrites(spelled, current))).toEqual(record(current))
  })

  it('counts as landed only what the site holds exactly as planned', () => {
    const landed = landedWrites(cut({}, {a: {v: 2}, b: {v: 2}, c: {v: 2}}), state({a: {v: 2}, b: {v: 3}}))
    expect(record(landed)).toEqual({a: {v: 2}})
  })

  it('expects the site to hold what landed, and the state before for the rest', () => {
    const snapshot = cut({a: 1, b: 1, gone: 1, kept: 1}, {a: 2, b: 2}, ['a', 'b', 'gone'])
    const expected = expectedAfterCut(snapshot, state({a: 2, b: 'edited'}))
    expect(record(expected)).toEqual({a: 2, b: 1, kept: 1})
  })

  it('puts back the items of the push, and leaves the others as they are now', () => {
    // `c` was edited and `d` deleted on the site since: not this push's.
    expect(target(cut({a: 1, b: 1, c: 1, d: 1}, {a: 2, b: 2}, ['a', 'b']), {a: 2, b: 1, c: 'edited'})).toEqual({
      after: {a: 2, b: 1, c: 'edited'},
      before: {a: 1, b: 1, c: 'edited'},
    })
  })

  it('does not claim a value that is neither the one before nor the one planned', () => {
    expect(target(cut({a: 1}, {a: 2}, ['a']), {a: 'edited'})).toEqual({after: {a: 1}, before: {a: 1}})
  })

  it('puts back an item the push deleted', () => {
    expect(target(cut({a: 1}, {}, ['a']), {})).toEqual({after: {}, before: {a: 1}})
  })

  it('keeps an item created since when the rollback does not delete, whatever it holds', () => {
    expect(target(cut({a: 1}, {new: 2}, ['new']), {a: 1, new: 'normalized', other: 1})).toEqual({
      after: {a: 1, new: 'normalized', other: 1},
      before: {a: 1},
    })
  })

  it('removes only what the push created when the rollback deletes', () => {
    expect(target(cut({a: 1}, {new: 2}, ['new']), {a: 1, new: 2, other: 1}, () => true)).toEqual({
      after: {a: 1, new: 2, other: 1},
      before: {a: 1, other: 1},
    })
  })

  it('restores everything when the push could touch any item', () => {
    expect(target(cut({a: 1, b: 1}, {}), {a: 2, new: 1}, () => true)).toEqual({after: {a: 1}, before: {a: 1, b: 1}})
  })
})
