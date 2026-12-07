import {describe, expect, it} from 'vitest'

import {compareVersions, isExactVersion, versionJump} from '../../src/utils/version.js'

describe('isExactVersion', () => {
  it('accepts 2-4 segment versions with an optional prerelease tag', () => {
    for (const v of ['6.0', '9.4.2', '4.9.8.300', '3.0.0-beta1', '2.1.0-RC.2']) {
      expect(isExactVersion(v), v).toBe(true)
    }
  })

  it('rejects Composer constraints and junk', () => {
    for (const v of ['^9.4', '~1.2', '>=8.0', '*', '9.4.x', '9.4.2 || 9.5.0', 'latest', '', 'garbage']) {
      expect(isExactVersion(v), v).toBe(false)
    }
  })

  it('rejects a prerelease suffix on fewer than 3 numeric segments', () => {
    // compare-versions' own validate() (which compareVersions() defers to) can't order these,
    // so accepting them here would let isDowngrade() silently treat a real downgrade as
    // unorderable and skip the --force gate.
    for (const v of ['9-beta', '0.9-beta', '6.0-RC.2']) {
      expect(isExactVersion(v), v).toBe(false)
    }
  })
})

describe('compareVersions', () => {
  it('orders numerically and puts a prerelease below the matching release', () => {
    expect(compareVersions('9.10.0', '9.9.0')).toBe(1)
    expect(compareVersions('1.0.0-beta', '1.0.0')).toBe(-1)
    expect(compareVersions('6.0', '6.0.0')).toBe(0)
  })

  it('returns null when either side is not a comparable version', () => {
    expect(compareVersions('latest', '9.4.2')).toBeNull()
    expect(compareVersions('9.4.2', 'nonsense')).toBeNull()
  })
})

describe('isExactVersion boundaries', () => {
  it.each([
    ['9', true],
    ['1.2.3.4-beta', true],
    ['1.2.3.4.5', false],
    ['1.2.3.4.5-beta', false],
    ['1.2.3-', false],
    ['v1.2.3', false],
    ['1.2.3 ', false],
    [' 1.2.3', false],
    ['1.2.3-beta 1', false],
    ['1..2', false],
  ])('%j is %s', (value, expected) => {
    expect(isExactVersion(value)).toBe(expected)
  })
})

describe('compareVersions order', () => {
  it('returns -1, 0 and 1', () => {
    expect(compareVersions('1.0.0', '2.0.0')).toBe(-1)
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0)
    expect(compareVersions('2.0.1', '2.0.0')).toBe(1)
  })
})

describe('versionJump', () => {
  it('ignores a v prefix on the major segment', () => {
    expect(versionJump('v1.0.0', '1.1.0')).toBe('minor')
  })
})

describe('versionJump, not comparable', () => {
  it('is null when either side is not a version', () => {
    expect(versionJump('latest', '1.0.0')).toBeNull()
    expect(versionJump('1.0.0', 'latest')).toBeNull()
  })
})
