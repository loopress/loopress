import {Config} from '@oclif/core'
import {describe, expect, it} from 'vitest'

describe('lps api, renamed lps route', () => {
  it('still resolves every old api command to its route command', async () => {
    const config = await Config.load({root: process.cwd()})
    for (const action of ['diff', 'list', 'pull', 'push', 'rm', 'rollback']) {
      expect(config.findCommand(`api:${action}`), `api:${action}`).toBeDefined()
      expect(config.findCommand(`route:${action}`)?.hidden).toBeFalsy()
    }

    expect(config.findCommand('api:remove')).toBeDefined()
  })
})
