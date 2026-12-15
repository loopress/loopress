import {beforeEach, describe, expect, it, vi} from 'vitest'

<<<<<<< Updated upstream
=======
import ApiRm from '../../src/commands/route/rm.js'
>>>>>>> Stashed changes
import BlockRm from '../../src/commands/block/rm.js'
import CptRm from '../../src/commands/cpt/rm.js'
import ApiRm from '../../src/commands/route/rm.js'
import SnippetRm from '../../src/commands/snippet/rm.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

const ci = vi.hoisted(() => ({known: false}))
vi.mock('../../src/lib/ci.js', () => ({isCi: () => ci.known, isKnownCiProvider: () => ci.known}))
vi.mock('@inquirer/prompts', () => ({confirm: vi.fn().mockResolvedValue(true)}))
vi.mock('../../src/lib/snapshot-store.js', async (importOriginal) => ({...(await importOriginal<Record<string, unknown>>()), writeSnapshot: vi.fn().mockResolvedValue('1')}))
vi.mock('../../src/lib/interactive.js', () => ({isInteractive: () => false}))

type Internals = {
  dryRun: boolean
  localConfig: Record<string, unknown>
  siteConfig: EnvironmentConfig
  wpClient: {delete: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>}
  yes: boolean
}

type Case = {argv: string[]; Command: new (argv: string[], config: typeof fakeOclifConfig) => {run(): Promise<unknown>}; name: string;}

const cases: Case[] = [
  {argv: ['book'], Command: CptRm, name: 'cpt rm (declared types)'},
  {argv: ['hello'], Command: ApiRm, name: 'api rm (php files)'},
  {argv: ['hero'], Command: BlockRm, name: 'block rm'},
  {argv: ['12'], Command: SnippetRm, name: 'snippet rm'},
]

function make({argv, Command}: Case, envName: string, yes: boolean) {
  const cmd = new Command(argv, fakeOclifConfig)
  silenceLogs(cmd as never)
  const internals = cmd as unknown as Internals
  internals.dryRun = false
  internals.yes = yes
  internals.localConfig = {}
  internals.siteConfig = makeEnv(envName, 'https://acme.com')
  const del = vi.fn().mockResolvedValue({})
  internals.wpClient = {delete: del, get: vi.fn().mockResolvedValue([]), post: vi.fn().mockResolvedValue({})}
  return {cmd, del}
}

describe.each(cases)('$name production guard', (testCase) => {
  beforeEach(() => {
    ci.known = false
  })

  it('refuses --yes alone on a production environment outside a CI', async () => {
    const {cmd, del} = make(testCase, 'production', true)
    await expect(cmd.run()).rejects.toThrow('--yes alone is not enough here')
    expect(del).not.toHaveBeenCalled()
  })

  it('passes --yes in a detected CI on a production environment', async () => {
    ci.known = true
    const {cmd, del} = make(testCase, 'production', true)
    await cmd.run()
    expect(del).toHaveBeenCalledTimes(1)
  })

  it('passes --yes on a staging environment as before', async () => {
    const {cmd, del} = make(testCase, 'staging', true)
    await cmd.run()
    expect(del).toHaveBeenCalledTimes(1)
  })
})
