import {describe, expect, it} from 'vitest'

import {lineDate, parseSince, selectLines} from '../../src/core/site-logs.js'
import {stripTerminalControls} from '../../src/utils/strip-terminal-controls.js'

const at = Date.parse('2026-12-25T10:00:00Z')
const lines = [
  '[25-Dec-2026 09:00:00 UTC] PHP Warning: old',
  '[25-Dec-2026 10:00:00 UTC] PHP Fatal error: Uncaught Error',
  'Stack trace:',
  '#0 routes/catalog.php(3)',
  '[25-Dec-2026 10:05:00 UTC] PHP Notice: last',
]

describe('site logs', () => {
  it('dates PHP lines in any zone, and profile lines', () => {
    expect(lineDate(lines[1] ?? '')).toBe(at)
    expect(lineDate('[25-Dec-2026 11:00:00 Europe/Paris] x')).toBe(at)
    expect(lineDate('{"time":"2026-12-25T10:00:00Z","uri":"/"}')).toBe(at)
    expect(lineDate('#0 routes/catalog.php(3)')).toBeUndefined()
  })

  it('dates a PHP line just before the clocks change', () => {
    expect(lineDate('[29-Mar-2026 01:30:00 Europe/Paris] x')).toBe(Date.parse('2026-03-29T00:30:00Z'))
  })

  it('keeps a stack trace with its dated line, for since and grep', () => {
    expect(selectLines(lines, {limit: 100, since: at}).lines).toEqual(lines.slice(1))
    expect(selectLines(lines, {grep: 'CATALOG', limit: 100}).lines).toEqual(lines.slice(1, 4))
  })

  it('keeps the last lines and counts the others', () => {
    expect(selectLines(lines, {limit: 2})).toEqual({firstAt: at - 3_600_000, lines: lines.slice(-2), total: 5})
  })

  it('reads durations, dates and push', () => {
    expect(parseSince('10m')).toEqual({kind: 'duration', ms: 600_000})
    expect(parseSince('2026-12-25')).toEqual({at: at - 36_000_000, kind: 'date'})
    expect(parseSince('2026-12-25T11:00+01:00')).toEqual({at, kind: 'date'})
    expect(parseSince('2026-12-25 10:00')).toEqual({at, kind: 'date'})
    expect(parseSince('push')).toEqual({kind: 'push'})
    expect(() => parseSince('yesterday')).toThrow('Invalid --since')
    expect(() => parseSince('2026-02-30')).toThrow('Invalid --since')
    expect(() => parseSince('2026-02-29T10:00+01:00')).toThrow('Invalid --since')
    expect(parseSince('2028-02-29')).toMatchObject({kind: 'date'})
  })

  it('removes escape sequences and control characters, not tabs', () => {
    const hostile = 'a\u{1B}[2Jb\u{1B}]0;title\u{7}c\u{1B}]8;;http://x\u{1B}\\d\re\u{9B}31mf\u{202E}g\th\u{0}'
    expect(stripTerminalControls(hostile)).toBe('abcdefg\th')
    expect(stripTerminalControls('a\u{1B}[31mred\u{1B}[0m\tb')).toBe('ared\tb')
  })
})
