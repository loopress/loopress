/* eslint-disable @typescript-eslint/non-nullable-type-assertion-style -- argv[2] is a string at runtime */
import {describe, expect, it, vi} from 'vitest'

import hook from '../../src/hooks/prerun.js'
import {askTelemetryConsent} from '../../src/lib/telemetry-consent.js'

vi.mock('../../src/lib/telemetry-consent.js', () => ({askTelemetryConsent: vi.fn()}))

function run(id: string, argv: string[] = [], argv2?: string) {
  const context = {exit: vi.fn(), warn: vi.fn()}
  const original = process.argv[2]
  if (argv2 !== undefined) process.argv[2] = argv2
  const call = (hook as unknown as (this: typeof context, options: unknown) => Promise<void>).call(context, {argv, Command: {id}})
  return {call, context, restore() {
      process.argv[2] = (original as string)
    }}
}

describe('prerun hook', () => {
  it('asks for telemetry consent before a command', async () => {
    vi.mocked(askTelemetryConsent).mockReset()
    const {call, context} = run('push')
    await call
    expect(askTelemetryConsent).toHaveBeenCalledTimes(1)
    expect(context.warn).not.toHaveBeenCalled()
  })

  it('does not ask for the telemetry commands, nor with --json', async () => {
    vi.mocked(askTelemetryConsent).mockReset()
    await run('telemetry:on').call
    await run('telemetry').call
    await run('push', ['--json']).call
    expect(askTelemetryConsent).not.toHaveBeenCalled()
  })

  it('exits 130 when the question is interrupted', async () => {
    vi.mocked(askTelemetryConsent).mockRejectedValueOnce(new Error('SIGINT'))
    const {call, context} = run('push')
    await call
    expect(context.exit).toHaveBeenCalledWith(130)
  })

  it('warns once about the old `lps api` name', async () => {
    vi.mocked(askTelemetryConsent).mockReset()
    const first = run('route:push', [], 'api')
    await first.call
    first.restore()
    expect(first.context.warn).toHaveBeenCalledWith('`lps api` is now `lps route`, the old name will be removed at 1.0')
    const second = run('route:push', [], 'route')
    await second.call
    second.restore()
    expect(second.context.warn).not.toHaveBeenCalled()
    const third = run('push', [], 'api')
    await third.call
    third.restore()
    expect(third.context.warn).not.toHaveBeenCalled()
  })
})
