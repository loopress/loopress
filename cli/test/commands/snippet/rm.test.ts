import {confirm} from '@inquirer/prompts'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {isInteractive} from '../../../src/adapters/prompts/interactive.js'
import Rm from '../../../src/commands/snippet/rm.js'
import {SNIPPETS_ENDPOINT} from '../../../src/resources/snippet/format.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('../../../src/adapters/state/snapshot-store.js', async (importOriginal) => ({...(await importOriginal<Record<string, unknown>>()), writeSnapshot: vi.fn().mockResolvedValue('1')}))
vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: vi.fn(() => false)}))

function make(argv: string[], del: ReturnType<typeof vi.fn>, type = 'staging', site: Array<{id: number}> = []) {
  const cmd = new Rm(argv.filter((a) => !a.startsWith('--')), fakeOclifConfig)
  ;(cmd as unknown as {siteConfig: unknown}).siteConfig = makeEnv(type, 'https://acme.com')
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {delete: del, get: vi.fn().mockResolvedValue(site), post: vi.fn().mockResolvedValue({})}
  Object.assign(cmd, {dryRun: argv.includes('--dry-run'), yes: argv.includes('--yes')})
  const logs = silenceLogs(cmd)
  return {cmd, logs}
}

describe('snippet rm', () => {
  beforeEach(() => {
    vi.mocked(isInteractive).mockReturnValue(false)
    vi.mocked(confirm).mockReset()
  })

  it('deletes the snippet by id', async () => {
    const del = vi.fn().mockResolvedValue({})
    const {cmd, logs} = make(['12', '--yes'], del)
    const result = await cmd.run()
    expect(del).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/12`)
    expect(result).toEqual({id: 12, removed: true, status: 'success'})
    expect(logs.log).toHaveBeenCalledWith('Removed snippet 12 from https://acme.com')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('deletes nothing on a dry run', async () => {
    const del = vi.fn()
    const {cmd, logs} = make(['12', '--dry-run'], del, 'staging', [{id: 12}])
    const result = await cmd.run()
    expect(del).not.toHaveBeenCalled()
    expect(result).toEqual({id: 12, removed: false, status: 'dry-run'})
    expect(logs.log).toHaveBeenCalledWith('[dry-run] Would remove snippet 12 from https://acme.com')
  })

  it('previews the removal of a snippet the list leaves out', async () => {
    const {cmd} = make(['12', '--dry-run'], vi.fn())
    const get = vi.fn(async (path: string) => (path === `${SNIPPETS_ENDPOINT}/12` ? {id: 12} : []))
    ;(cmd as unknown as {wpClient: {get: typeof get}}).wpClient.get = get

    expect(await cmd.run()).toMatchObject({status: 'dry-run'})
  })

  it('says so when the snippet is not on the site', async () => {
    const del = vi.fn().mockRejectedValue(new Error('nope', {cause: {response: {statusCode: 404}}}))
    await expect(make(['12', '--yes'], del).cmd.run()).rejects.toThrow('Snippet 12 is not on https://acme.com')
  })

  it('passes any other delete error through unchanged', async () => {
    const del = vi.fn().mockRejectedValue(new Error('boom'))
    await expect(make(['12', '--yes'], del).cmd.run()).rejects.toThrow(/^boom$/u)
  })

  it('refuses without --yes in a non-interactive shell', async () => {
    const del = vi.fn()
    await expect(make(['12'], del).cmd.run()).rejects.toThrow('Removing snippet 12 needs confirmation. Re-run with --yes.')
    expect(del).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('asks first at a terminal and deletes on yes', async () => {
    vi.mocked(isInteractive).mockReturnValue(true)
    vi.mocked(confirm).mockResolvedValue(true)
    const del = vi.fn().mockResolvedValue({})
    const result = await make(['12'], del).cmd.run()
    expect(confirm).toHaveBeenCalledWith({default: false, message: 'Remove snippet 12 from https://acme.com?'})
    expect(del).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/12`)
    expect(result.status).toBe('success')
  })

  it('aborts and deletes nothing when the answer is no', async () => {
    vi.mocked(isInteractive).mockReturnValue(true)
    vi.mocked(confirm).mockResolvedValue(false)
    const del = vi.fn()
    const {cmd, logs} = make(['12'], del)
    const result = await cmd.run()
    expect(result).toEqual({id: 12, removed: false, status: 'aborted'})
    expect(logs.log).toHaveBeenCalledWith('Aborted.')
    expect(del).not.toHaveBeenCalled()
  })

  it('asks about a removal, not a push, on production', async () => {
    vi.mocked(isInteractive).mockReturnValue(true)
    vi.mocked(confirm).mockResolvedValue(false)
    const del = vi.fn()
    await expect(make(['12'], del, 'production').cmd.run()).rejects.toThrow('Aborted.')
    expect(confirm).toHaveBeenCalledWith({default: true, message: 'Remove from production (https://acme.com)?'})
    expect(del).not.toHaveBeenCalled()
  })
})
