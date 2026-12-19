import type * as NodeOs from 'node:os'

import {afterEach, describe, expect, it, vi} from 'vitest'

const os = vi.hoisted(() => ({hostname: vi.fn<() => string>()}))
vi.mock('node:os', async (importOriginal) => ({...(await importOriginal<typeof NodeOs>()), hostname: os.hostname}))

const {appPasswordName} = await import('../../../src/adapters/wordpress/app-password-name.js')

afterEach(() => {
  os.hostname.mockReset()
})

describe('appPasswordName', () => {
  it.each([
    ['laptop', 'Loopress CLI (laptop)'],
    ['  laptop  ', 'Loopress CLI (laptop)'],
    ['', 'Loopress CLI'],
    [' '.repeat(3), 'Loopress CLI'],
    ['\u{0}\u{1F}\u{7F}<>', 'Loopress CLI'],
    ['my<b>host</b>', 'Loopress CLI (mybhost/b)'],
    ['tab\there\nnew\rline', 'Loopress CLI (tabherenewline)'],
    // U+0020 and U+0080 sit just outside the stripped ranges.
    ['a b\u{80}c', 'Loopress CLI (a b\u{80}c)'],
    ['é-ü_1.local', 'Loopress CLI (é-ü_1.local)'],
  ])('names %j as %j', (machine, expected) => {
    os.hostname.mockReturnValue(machine)
    expect(appPasswordName()).toBe(expected)
  })

  it('keeps a name of exactly 100 characters whole', () => {
    // 'Loopress CLI (' + machine + ')' is 15 characters around the machine.
    const machine = 'm'.repeat(85)
    os.hostname.mockReturnValue(machine)
    expect(appPasswordName()).toBe(`Loopress CLI (${machine})`)
    expect(appPasswordName()).toHaveLength(100)
  })

  it('cuts a longer name to 100 characters and keeps the closing parenthesis', () => {
    os.hostname.mockReturnValue('m'.repeat(86))
    const name = appPasswordName()
    expect(name).toBe(`Loopress CLI (${'m'.repeat(85)})`)
    expect(name).toHaveLength(100)
  })
})
