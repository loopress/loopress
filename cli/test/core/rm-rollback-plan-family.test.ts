import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readSnapshotWithSite} from '../../src/adapters/state/site-snapshots.js'
import {writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import AcfRollback from '../../src/commands/acf/rollback.js'
import AppRm from '../../src/commands/app/rm.js'
import AppRollback from '../../src/commands/app/rollback.js'
import BlockRm from '../../src/commands/block/rm.js'
import BlockRollback from '../../src/commands/block/rollback.js'
import ComposerRollback from '../../src/commands/composer/rollback.js'
import CptRm from '../../src/commands/cpt/rm.js'
import CptRollback from '../../src/commands/cpt/rollback.js'
import FormRollback from '../../src/commands/form/rollback.js'
import HookRm from '../../src/commands/hook/rm.js'
import HookRollback from '../../src/commands/hook/rollback.js'
import MenuRollback from '../../src/commands/menu/rollback.js'
import MetaRm from '../../src/commands/meta/rm.js'
import MetaRollback from '../../src/commands/meta/rollback.js'
import OptionRm from '../../src/commands/option/rm.js'
import OptionRollback from '../../src/commands/option/rollback.js'
import PageRm from '../../src/commands/page/rm.js'
import PageRollback from '../../src/commands/page/rollback.js'
import PatternRm from '../../src/commands/pattern/rm.js'
import PatternRollback from '../../src/commands/pattern/rollback.js'
import PluginRollback from '../../src/commands/plugin/rollback.js'
import RoleRm from '../../src/commands/role/rm.js'
import RoleRollback from '../../src/commands/role/rollback.js'
import RouteRm from '../../src/commands/route/rm.js'
import RouteRollback from '../../src/commands/route/rollback.js'
import SnippetRm from '../../src/commands/snippet/rm.js'
import SnippetRollback from '../../src/commands/snippet/rollback.js'
import TaxonomyRm from '../../src/commands/taxonomy/rm.js'
import TaxonomyRollback from '../../src/commands/taxonomy/rollback.js'
import ChildThemeRollback from '../../src/commands/theme/child/rollback.js'
import ThemeStyleRollback from '../../src/commands/theme/style/rollback.js'
import ThemeVersionRollback from '../../src/commands/theme/version/rollback.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {getResourceStateProvider, type ResourceStateProvider} from '../../src/core/resource-state.js'
import {appProvider} from '../../src/resources/app/snapshot.js'
import {childThemeProvider} from '../../src/resources/child-theme/state.js'
import {composerProvider, pluginLockProvider, themeLockProvider} from '../../src/resources/dependencies/lockfile.js'
import {notFoundError} from '../helpers/http-error.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn().mockResolvedValue(true)}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => false}))
vi.mock('../../src/adapters/state/snapshot-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  writeSnapshot: vi.fn().mockResolvedValue('1'),
}))
vi.mock('../../src/adapters/state/site-snapshots.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readSnapshotWithSite: vi.fn(),
}))

type Runnable = new (argv: string[], config: typeof fakeOclifConfig) => {run(): Promise<unknown>}

// Every rm and every rollback goes through its one plan (core/rm-plan.ts, core/rollback-plan.ts):
// the rule that the state is saved before anything is deleted, and the rollback's refusal of
// changes made on the site since the push, are checked once per resource, so dropping either
// from its plan fails them all, not one.

async function run(Command: Runnable, argv: string[], wp: Record<string, unknown>, flags: {overwrite?: boolean; yes?: boolean} = {}) {
  const cmd = new Command(argv, fakeOclifConfig)
  silenceLogs(cmd as never)
  Object.assign(cmd, {
    dryRun: false,
    localConfig: {rootDir: '.'},
    overwrite: flags.overwrite ?? false,
    siteConfig: makeEnv('staging', 'https://acme.com'),
    wpClient: wp,
    yes: flags.yes ?? true,
  })
  return cmd.run()
}

// Every call the site sees, in order, and the state the providers read.
const calls: string[] = []
let siteState: ResourceState = new Map()

function readThrough(provider: ResourceStateProvider): void {
  vi.spyOn(provider, 'remote').mockImplementation(async () => {
    calls.push('read')
    return new Map(siteState)
  })
}

const RM = [
  {argv: ['book'], Command: CptRm, id: 'book', provider: 'cpt'},
  {argv: ['genre'], Command: TaxonomyRm, id: 'genre', provider: 'taxonomy'},
  {argv: ['price'], Command: MetaRm, id: 'price', provider: 'meta'},
  {argv: ['editor'], Command: RoleRm, id: 'editor', provider: 'role'},
  {argv: ['hero'], Command: PatternRm, id: 'hero', provider: 'pattern'},
  {argv: ['hello'], Command: RouteRm, id: 'hello', provider: 'route'},
  {argv: ['hello'], Command: HookRm, id: 'hello', provider: 'hook'},
  {argv: ['search'], Command: AppRm, id: 'search', provider: appProvider},
  {argv: ['hero'], Command: BlockRm, id: 'hero', provider: 'block'},
  {argv: ['blogname'], Command: OptionRm, id: 'blogname', provider: 'option'},
  {argv: ['legal'], Command: PageRm, id: 'legal', provider: 'page'},
  {argv: ['12'], Command: SnippetRm, id: '12', provider: 'snippet'},
] as const

describe.each(RM)('$Command.name rm through the rm plan ($id)', ({argv, Command, id, provider}) => {
  beforeEach(() => {
    calls.length = 0
    siteState = new Map([[id, {id}]])
    vi.mocked(writeSnapshot).mockClear()
    readThrough(typeof provider === 'string' ? getResourceStateProvider(provider) : provider)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads the state before deleting and saves it as a rollback snapshot', async () => {
    const wp = {
      async delete() {
        calls.push('delete')
        siteState.delete(id)
        return {}
      },
      async get() {
        // Gone once deleted: an option is read again, untracked, after the deletion.
        if (!siteState.has(id)) throw notFoundError()
        return {autoload: 'yes', link: 'https://acme.com/legal', references: [], status: 'publish', title: 'Legal', value: 'v'}
      },
      post: vi.fn().mockResolvedValue({}),
    }

    await run(Command, [...argv], wp)

    expect(calls.indexOf('read')).toBeGreaterThanOrEqual(0)
    expect(calls.indexOf('read')).toBeLessThan(calls.indexOf('delete'))
    const saved = vi.mocked(writeSnapshot).mock.calls[0]?.[0]
    expect(saved?.beforeState.has(id)).toBe(true)
    expect(saved?.afterState.has(id)).toBe(false)
  })
})

const ROLLBACK = {
  acf: [AcfRollback, 'acf'],
  app: [AppRollback, appProvider],
  block: [BlockRollback, 'block'],
  composer: [ComposerRollback, composerProvider],
  cpt: [CptRollback, 'cpt'],
  form: [FormRollback, 'form'],
  hook: [HookRollback, 'hook'],
  menu: [MenuRollback, 'menu'],
  meta: [MetaRollback, 'meta'],
  option: [OptionRollback, 'option'],
  page: [PageRollback, 'page'],
  pattern: [PatternRollback, 'pattern'],
  plugin: [PluginRollback, pluginLockProvider],
  role: [RoleRollback, 'role'],
  route: [RouteRollback, 'route'],
  snippet: [SnippetRollback, 'snippet'],
  taxonomy: [TaxonomyRollback, 'taxonomy'],
  'theme child': [ChildThemeRollback, childThemeProvider],
  'theme style': [ThemeStyleRollback, 'theme-style'],
  'theme version': [ThemeVersionRollback, themeLockProvider],
} as const

describe.each(Object.entries(ROLLBACK))('%s rollback through the rollback plan', (_name, [Command, provider]) => {
  beforeEach(() => {
    resetFakeOclifConfig()
    calls.length = 0
    // Changed on the site since the push that left `pushed`.
    siteState = new Map([['one', 'changed on the site']])
    vi.mocked(readSnapshotWithSite).mockResolvedValue({afterState: {one: 'pushed'}, beforeState: {one: 'before'}, createdAt: '2026-12-18T00:00:00.000Z', id: '1', resource: 'x'} as never)
    readThrough(typeof provider === 'string' ? getResourceStateProvider(provider) : provider)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetFakeOclifConfig()
  })

  it('refuses to roll back over a change made since the push, even with --yes, and writes nothing', async () => {
    const write = vi.fn().mockResolvedValue({})
    const wp = {delete: write, get: vi.fn().mockResolvedValue({}), post: write, put: write}

    await expect(run(Command as unknown as Runnable, [], wp)).rejects.toThrow('Re-run with --overwrite to roll back anyway')
    expect(write).not.toHaveBeenCalled()
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })
})
