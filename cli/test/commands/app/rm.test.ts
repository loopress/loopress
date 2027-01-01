import {confirm} from '@inquirer/prompts'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import Remove from '../../../src/commands/app/rm.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('../../../src/utils/ci.js', () => ({isCi: () => Boolean(process.env.CI), isKnownCiProvider: () => true}))
vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))
vi.mock('../../../src/adapters/state/snapshot-store.js', async (importOriginal) => ({...(await importOriginal<Record<string, unknown>>()), writeSnapshot: vi.fn().mockResolvedValue('1')}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))

type RemoveInternals = {
  dryRun: boolean
  siteConfig: EnvironmentConfig
  wpClient: {delete: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>}
  yes: boolean
}

function makeCmd(opts: {dryRun?: boolean; env?: EnvironmentConfig; yes?: boolean} = {}) {
  // A dry run checks the app is on the site, like the real run.
  const apps = opts.dryRun ? [{committed: false, name: 'search'}] : []
  const cmd = new Remove(['search'], fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const internals = cmd as unknown as RemoveInternals
  internals.dryRun = opts.dryRun ?? false
  internals.yes = opts.yes ?? false
  internals.siteConfig = opts.env ?? makeEnv('staging', 'https://staging.acme.com')
  const del = vi.fn().mockResolvedValue({})
  internals.wpClient = {delete: del, get: vi.fn().mockResolvedValue(apps), post: vi.fn().mockResolvedValue({})}
  return {cmd, del, logs}
}

describe('app remove', () => {
  beforeEach(() => {
    interactive.value = false
    vi.mocked(confirm).mockReset()
    vi.mocked(writeSnapshot).mockClear()
  })

  it('does not touch the site on a dry run', async () => {
    const {cmd, del} = makeCmd({dryRun: true})

    const result = await cmd.run()

    expect(del).not.toHaveBeenCalled()
    expect(result).toMatchObject({deleted: false, status: 'dry-run'})
  })

  it('previews the removal of an app whose directory is gone but not its record', async () => {
    const {cmd} = makeCmd({dryRun: true})
    const get = vi.fn(async (path: string) => (path === 'loopress/v1/apps' ? [] : {files: []}))
    ;(cmd as unknown as RemoveInternals).wpClient.get = get

    expect(await cmd.run()).toMatchObject({status: 'dry-run'})
    expect(get).toHaveBeenCalledWith('loopress/v1/apps/search/manifest')
  })

  it('saves the committed builds alone, not that a file of another app was edited on the site', async () => {
    const {cmd} = makeCmd({yes: true})
    ;(cmd as unknown as RemoveInternals).wpClient.get = vi.fn(async (path: string) =>
      path === 'loopress/v1/apps' ? [{committed: true, name: 'other'}, {committed: false, name: 'search'}] : {buildId: 'b1', files: [], intact: false},
    )

    await cmd.run()

    const saved = vi.mocked(writeSnapshot).mock.calls[0]?.[0]
    expect(saved?.beforeState.get('other')).toMatchObject({buildId: 'b1'})
    expect(saved?.beforeState.get('other')).not.toHaveProperty('intact')
    expect(saved?.afterState.get('other')).not.toHaveProperty('intact')
  })

  it('deletes the app without prompting outside a TTY on a non-production env', async () => {
    const {cmd, del} = makeCmd()

    const result = await cmd.run()

    expect(del).toHaveBeenCalledWith('loopress/v1/apps/search')
    expect(confirm).not.toHaveBeenCalled()
    expect(result).toMatchObject({deleted: true, name: 'search', status: 'success'})
  })

  it('refuses a non-interactive production delete without --yes', async () => {
    const {cmd, del} = makeCmd({env: makeEnv('production', 'https://acme.com')})

    await expect(cmd.run()).rejects.toThrow('production')
    expect(del).not.toHaveBeenCalled()
  })

  it('allows a production delete when --yes is passed', async () => {
    const {cmd, del} = makeCmd({env: makeEnv('production', 'https://acme.com'), yes: true})

    const result = await cmd.run()

    expect(del).toHaveBeenCalledWith('loopress/v1/apps/search')
    expect(result).toMatchObject({deleted: true, status: 'success'})
  })

  it('aborts when the interactive confirmation is declined', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(false)
    const {cmd, del} = makeCmd()

    const result = await cmd.run()

    expect(del).not.toHaveBeenCalled()
    expect(result).toMatchObject({deleted: false, status: 'aborted'})
  })
  it('names the app and the site in every message', async () => {
    const dry = makeCmd({dryRun: true})
    await dry.cmd.run()
    expect(dry.logs.log.mock.calls).toEqual([['[dry-run] Would delete app "search" from https://staging.acme.com']])

    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(false)
    const declined = makeCmd()
    await declined.cmd.run()
    expect(confirm).toHaveBeenCalledWith({default: false, message: 'Delete app "search" from https://staging.acme.com?'})
    expect(declined.logs.log.mock.calls).toEqual([['Aborted.']])
  })

  it('asks about a removal on production at a terminal, and deletes once both prompts are accepted', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValue(true)
    const {cmd, del, logs} = makeCmd({env: makeEnv('production', 'https://acme.com')})

    await cmd.run()

    expect(vi.mocked(confirm).mock.calls.map(([options]) => options.message)).toEqual(['Remove from production (https://acme.com)?', 'Delete app "search" from https://acme.com?'])
    expect(del).toHaveBeenCalledWith('loopress/v1/apps/search')
    expect(logs.log).toHaveBeenCalledWith('Removed app "search" from https://acme.com')
  })

  it('does not ask with --yes at a terminal', async () => {
    interactive.value = true
    const {cmd, del} = makeCmd({yes: true})

    await cmd.run()

    expect(confirm).not.toHaveBeenCalled()
    expect(del).toHaveBeenCalled()
  })
})
