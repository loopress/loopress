import {beforeEach, describe, expect, it, vi} from 'vitest'

import {renameWithRetry} from '../../src/utils/rename-retry.js'

const rename = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', () => ({rename}))
const sleep = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('node:timers/promises', () => ({setTimeout: sleep}))

const fail = (code: string) => Object.assign(new Error(code), {code})

describe('renameWithRetry', () => {
  beforeEach(() => {
    rename.mockReset()
    sleep.mockClear()
  })

  it('retries on EPERM and EBUSY then succeeds', async () => {
    rename.mockRejectedValueOnce(fail('EPERM')).mockRejectedValueOnce(fail('EBUSY')).mockResolvedValueOnce(undefined)
    await renameWithRetry('a', 'b', 5, 1)
    expect(rename).toHaveBeenCalledTimes(3)
  })

  it('gives up after the allowed attempts', async () => {
    rename.mockRejectedValue(fail('EPERM'))
    await expect(renameWithRetry('a', 'b', 3, 1)).rejects.toThrow('EPERM')
    expect(rename).toHaveBeenCalledTimes(3)
  })

  it('does not retry other errors', async () => {
    rename.mockRejectedValue(fail('ENOENT'))
    await expect(renameWithRetry('a', 'b', 5, 1)).rejects.toThrow('ENOENT')
    expect(rename).toHaveBeenCalledTimes(1)
  })

  it('waits a growing delay between attempts', async () => {
    rename.mockRejectedValue(fail('EBUSY'))
    await expect(renameWithRetry('a', 'b', 3, 10)).rejects.toThrow('EBUSY')
    expect(sleep.mock.calls).toEqual([[10], [20]])
  })

  it('does not retry a non-Error value, whatever its code', async () => {
    rename.mockRejectedValue({code: 'EPERM'})
    await expect(renameWithRetry('a', 'b', 5, 1)).rejects.toEqual({code: 'EPERM'})
    expect(rename).toHaveBeenCalledTimes(1)
  })
})
