import {afterEach, beforeEach, describe, expect, it, type Mock, vi} from 'vitest'

import type * as SpinnerModule from '../../src/render/spinner.js'

describe('withSpinner', () => {
  const originalIsTTY = process.stderr.isTTY
  const originalCI = process.env.CI
  let stderrWrite: Mock<(chunk: unknown) => boolean>
  let withoutSpinner: typeof SpinnerModule.withoutSpinner
  let withSpinner: typeof SpinnerModule.withSpinner

  beforeEach(async () => {
    // The spinner keeps its frame in module state: a fresh module per test, so a test that ticks
    // it does not decide which frame the next one draws.
    vi.resetModules()
    ;({withoutSpinner, withSpinner} = await import('../../src/render/spinner.js'))
    stderrWrite = vi.fn<(chunk: unknown) => boolean>(() => true)
    vi.spyOn(process.stderr, 'write').mockImplementation(stderrWrite)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    process.stderr.isTTY = true
    delete process.env.CI
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.stderr.isTTY = originalIsTTY
    process.env.CI = originalCI
  })

  const drawn = () => stderrWrite.mock.calls.map(([chunk]) => String(chunk)).join('')

  it('draws the label on stderr while pending, then clears it and restores both streams', async () => {
    const stdoutWrite = process.stdout.write
    const stderrWriteBefore = process.stderr.write

    const result = await withSpinner('Waiting for example.com', async () => {
      expect(process.stderr.write).not.toBe(stderrWriteBefore)
      return 42
    })

    expect(result).toBe(42)
    expect(drawn()).toContain('Waiting for example.com')
    expect(drawn().endsWith('\r\u{1B}[2K')).toBe(true)
    expect(process.stdout.write).toBe(stdoutWrite)
    expect(process.stderr.write).toBe(stderrWriteBefore)
  })

  it('stops even when the work throws', async () => {
    const stderrWriteBefore = process.stderr.write
    await expect(
      withSpinner('x', async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(process.stderr.write).toBe(stderrWriteBefore)
  })

  it('shares one spinner across overlapping waits, keeping the outer label', async () => {
    await withSpinner('outer', async () => {
      await Promise.all([withSpinner('inner', async () => {}), withSpinner('inner', async () => {})])
    })

    expect(drawn()).not.toContain('inner')
  })

  it('draws nothing outside a TTY or in CI, so --json and pipes stay clean', async () => {
    process.stderr.isTTY = false
    await withSpinner('x', async () => {})
    process.stderr.isTTY = true
    process.env.CI = 'true'
    await withSpinner('x', async () => {})

    expect(stderrWrite).not.toHaveBeenCalled()
  })

  async function listrLike(): Promise<void> {
    stderrWrite.mockClear()
    await withSpinner('inside listr', async () => {})
    expect(stderrWrite).not.toHaveBeenCalled()
  }

  it('steps aside for withoutSpinner (Listr) and comes back while a wait is still pending', async () => {
    await withSpinner('outer', async () => {
      await withoutSpinner(listrLike)
      expect(drawn()).toContain('outer')
    })
  })

  it('cuts the line to the terminal width, 80 columns when unknown', async () => {
    const {columns} = process.stderr
    try {
      process.stderr.columns = 10
      await withSpinner('abcdefghijkl', async () => {})
      expect(String(stderrWrite.mock.calls[0]?.[0])).toBe('\r\u{1B}[2K⠋ abcdefg')

      stderrWrite.mockClear()
      process.stderr.columns = undefined as unknown as number
      await withSpinner('y'.repeat(200), async () => {})
      expect(String(stderrWrite.mock.calls[0]?.[0])).toBe(`\r\u{1B}[2K⠋ ${'y'.repeat(77)}`)
    } finally {
      process.stderr.columns = columns
    }
  })

  it('clears the line around a write on either stream, then redraws it, passing the write through', async () => {
    const stdoutWrite = vi.fn<(chunk: unknown) => boolean>(() => false)
    vi.spyOn(process.stdout, 'write').mockImplementation(stdoutWrite)

    await withSpinner('busy', async () => {
      stderrWrite.mockClear()
      expect(process.stdout.write('hello')).toBe(false)
      expect(stdoutWrite.mock.calls).toEqual([['hello']])
      expect(stderrWrite.mock.calls.map(([chunk]) => String(chunk))).toEqual(['\r\u{1B}[2K', '\r\u{1B}[2K⠋ busy'])

      stderrWrite.mockClear()
      expect(process.stderr.write('oops')).toBe(true)
      expect(stderrWrite.mock.calls.map(([chunk]) => String(chunk))).toEqual(['\r\u{1B}[2K', 'oops', '\r\u{1B}[2K⠋ busy'])
    })
  })

  it('moves to the next frame every 80 ms, and stops moving once done', async () => {
    vi.useFakeTimers()
    try {
      const {promise, resolve: finish} = Promise.withResolvers<void>()
      const pending = withSpinner('tick', async () => promise)
      stderrWrite.mockClear()
      vi.advanceTimersByTime(80)
      expect(stderrWrite.mock.calls.map(([chunk]) => String(chunk))).toEqual(['\r\u{1B}[2K⠙ tick'])
      finish()
      await pending
      stderrWrite.mockClear()
      vi.advanceTimersByTime(800)
      expect(stderrWrite).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not start for withoutSpinner with no pending wait, nor for a wait inside it', async () => {
    const stderrWriteBefore = process.stderr.write
    await withoutSpinner(async () => withSpinner('inside', async () => {}))
    expect(stderrWrite).not.toHaveBeenCalled()
    expect(process.stderr.write).toBe(stderrWriteBefore)
  })

  it('does not come back after withoutSpinner once the terminal is no longer interactive', async () => {
    await withSpinner('outer', async () => {
      await withoutSpinner(async () => {
        process.env.CI = 'true'
      })
      stderrWrite.mockClear()
      process.stderr.write('plain')
      expect(stderrWrite.mock.calls.map(([chunk]) => String(chunk))).toEqual(['plain'])
    })
  })
})

