import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const oclif = vi.hoisted(() => ({flush: vi.fn(), handle: vi.fn(), run: vi.fn()}))

vi.mock('@oclif/core', () => oclif)

const {execute, isPromptCancel} = await import('../../src/core/execute.js')

// The class @inquirer/prompts rejects with, by name only, like the code that checks it.
class ExitPromptError extends Error {
  override name = 'ExitPromptError'
}

const cancel = () => new ExitPromptError('User force closed the prompt with SIGINT')

describe('execute()', () => {
  beforeEach(() => {
    oclif.flush.mockReset().mockResolvedValue(undefined)
    oclif.handle.mockReset().mockResolvedValue(undefined)
    oclif.run.mockReset()
    process.exitCode = undefined
  })

  afterEach(() => {
    process.exitCode = undefined
    vi.restoreAllMocks()
  })

  it('runs the command and flushes', async () => {
    oclif.run.mockResolvedValue(undefined)

    await execute(['status'], 'file:///bin/run.js')

    expect(oclif.run).toHaveBeenCalledWith(['status'], 'file:///bin/run.js')
    expect(oclif.flush).toHaveBeenCalled()
    expect(oclif.handle).not.toHaveBeenCalled()
  })

  it('prints one line and exits 130 when a prompt is closed with Ctrl+C', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    oclif.run.mockRejectedValue(cancel())

    await execute(['push'], 'file:///bin/run.js')

    expect(stderr).toHaveBeenCalledWith('Aborted.\n')
    expect(process.exitCode).toBe(130)
    expect(oclif.handle).not.toHaveBeenCalled()
  })

  it('leaves every other error to oclif', async () => {
    const error = new Error('boom')
    oclif.run.mockRejectedValue(error)

    await execute(['push'], 'file:///bin/run.js')

    expect(oclif.handle).toHaveBeenCalledWith(error)
    expect(process.exitCode).toBeUndefined()
  })
})

describe('isPromptCancel()', () => {
  it('is true only for an ExitPromptError', () => {
    expect(isPromptCancel(cancel())).toBe(true)
    expect(isPromptCancel(new Error('ExitPromptError'))).toBe(false)
    expect(isPromptCancel('ExitPromptError')).toBe(false)
  })
})
