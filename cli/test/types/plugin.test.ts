import {describe, expect, it} from 'vitest'

import {pinActive, pinProblem} from '../../src/types/plugin.js'

describe('pinProblem', () => {
  it('accepts a version string or a {version, active} object', () => {
    expect(pinProblem('akismet', '5.3')).toBeUndefined()
    expect(pinProblem('akismet', {active: false, version: '5.3'})).toBeUndefined()
  })

  it.each([
    [null, 'plugin "akismet" must map to a version string or {version, active}'],
    [42, 'plugin "akismet" must map to a version string or {version, active}'],
    [['5.3'], 'plugin "akismet" must map to a version string or {version, active}'],
    [{version: 5}, 'plugin "akismet" must map to a version string or {version, active}'],
    [
      {activate: true, verison: '5.3'},
      'plugin "akismet" has unknown key(s) "activate" (did you mean "active"?), "verison" (did you mean "version"?): a pin is a version string or {version, active}',
    ],
    [{sion: '5.3', version: '5.3'}, 'plugin "akismet" has unknown key(s) "sion": a pin is a version string or {version, active}'],
    [{Active: true, version: '5.3'}, 'plugin "akismet" has unknown key(s) "Active" (did you mean "active"?): a pin is a version string or {version, active}'],
    [{ac: true, version: '5.3'}, 'plugin "akismet" has unknown key(s) "ac": a pin is a version string or {version, active}'],
    [{x: true, version: '5.3'}, 'plugin "akismet" has unknown key(s) "x": a pin is a version string or {version, active}'],
  ])('explains %j', (pin, message) => {
    expect(pinProblem('akismet', pin)).toBe(message)
  })
})

describe('pinActive', () => {
  it.each([
    [undefined, true],
    ['5.3', true],
    [{version: '5.3'}, true],
    [{active: true, version: '5.3'}, true],
    [{active: false, version: '5.3'}, false],
  ])('%j is active: %s', (pin, active) => {
    expect(pinActive(pin)).toBe(active)
  })
})
