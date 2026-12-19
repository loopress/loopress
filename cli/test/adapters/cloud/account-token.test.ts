import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const getAuth = vi.fn()
vi.mock('../../../src/config/auth.manager.js', () => ({authManager: {getAuth}}))

describe('resolveAccountToken', () => {
  beforeEach(() => {
    vi.resetModules()
    getAuth.mockReturnValue({token: 'saved'})
    vi.stubEnv('LOOPRESS_ACCOUNT_TOKEN', '')
    vi.stubEnv('LOOPRESS_TOKEN', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('prefers LOOPRESS_ACCOUNT_TOKEN without a warning', async () => {
    vi.stubEnv('LOOPRESS_ACCOUNT_TOKEN', 'new')
    vi.stubEnv('LOOPRESS_TOKEN', 'old')
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const {resolveAccountToken} = await import('../../../src/adapters/cloud/account-token.js')
    expect(resolveAccountToken()).toBe('new')
    expect(write).not.toHaveBeenCalled()
  })

  it('falls back to LOOPRESS_TOKEN with one warning', async () => {
    vi.stubEnv('LOOPRESS_TOKEN', 'old')
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const {resolveAccountToken} = await import('../../../src/adapters/cloud/account-token.js')
    expect(resolveAccountToken()).toBe('old')
    expect(resolveAccountToken()).toBe('old')
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('falls back to the lps login token', async () => {
    const {resolveAccountToken} = await import('../../../src/adapters/cloud/account-token.js')
    expect(resolveAccountToken()).toBe('saved')
  })
})
