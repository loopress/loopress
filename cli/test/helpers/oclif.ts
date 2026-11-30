import type {Command, Config} from '@oclif/core'

import {vi} from 'vitest'

export const fakeOclifConfig = {
  configDir: '/fake/config',
  dataDir: '/fake/data',
  runCommand: vi.fn(),
  // eslint-disable-next-line @typescript-eslint/promise-function-async -- fake of an async method, no await needed
  runHook: () => Promise.resolve({failures: [], successes: []}),
} as unknown as Config

// fakeOclifConfig is a shared singleton imported across many test files. `restoreMocks` in
// vitest.config.ts only restores vi.spyOn spies, not this plain vi.fn(), so any suite that
// asserts on `runCommand` call counts must call this in its beforeEach.
export function resetFakeOclifConfig(): void {
  vi.mocked(fakeOclifConfig.runCommand).mockReset()
}

export function silenceLogs(cmd: Pick<Command, 'log' | 'warn'>) {
  const log = vi.spyOn(cmd, 'log').mockImplementation(() => {})
  const warn = vi.spyOn(cmd, 'warn').mockImplementation((input) => input)
  return {log, warn}
}
