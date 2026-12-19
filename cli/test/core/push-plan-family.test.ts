import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen} from '../../src/adapters/state/last-seen.js'
import AcfPush from '../../src/commands/acf/push.js'
import BlockPush from '../../src/commands/block/push.js'
import CptPush from '../../src/commands/cpt/push.js'
import FormPush from '../../src/commands/form/push.js'
import HookPush from '../../src/commands/hook/push.js'
import MenuPush from '../../src/commands/menu/push.js'
import MetaPush from '../../src/commands/meta/push.js'
import OptionPush from '../../src/commands/option/push.js'
import PagePush from '../../src/commands/page/push.js'
import PatternPush from '../../src/commands/pattern/push.js'
import RolePush from '../../src/commands/role/push.js'
import RoutePush from '../../src/commands/route/push.js'
import SnippetPush from '../../src/commands/snippet/push.js'
import TaxonomyPush from '../../src/commands/taxonomy/push.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {getResourceStateProvider} from '../../src/core/resource-state.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn().mockResolvedValue(false)}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => false}))
vi.mock('../../src/adapters/state/last-seen.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readLastSeen: vi.fn(),
  writeLastSeen: vi.fn(),
}))
vi.mock('../../src/adapters/state/site-snapshots.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readSnapshotWithSite: vi.fn().mockRejectedValue(new Error('none')),
  sendSiteSnapshot: vi.fn(),
}))

type Runnable = new (argv: string[], config: typeof fakeOclifConfig) => {run(): Promise<unknown>}

// Every push that reads the site first goes through the one push plan (core/push-plan.ts): the
// statuses that skip what the site already holds (#649) and the refusal of changes made on the
// site outside Loopress are checked once per resource, so dropping either from the plan fails
// them all, not one.
const PUSHES = [
  {Command: AcfPush, id: 'field-groups/group_a', resource: 'acf'},
  {Command: BlockPush, id: 'hero', resource: 'block'},
  {Command: CptPush, id: 'book', resource: 'cpt'},
  {Command: FormPush, id: '7', resource: 'form'},
  {Command: HookPush, id: 'hello.php', resource: 'hook'},
  {Command: MenuPush, id: 'menu/main', resource: 'menu'},
  {Command: MetaPush, id: 'price', resource: 'meta'},
  {file: {name: 'x.json', text: '{"name":"blogname","autoload":"yes","value":"mine"}'}, Command: OptionPush, id: 'blogname', resource: 'option'},
  {Command: PagePush, id: 'legal', resource: 'page'},
  {Command: PatternPush, id: 'hero', resource: 'pattern'},
  {Command: RolePush, id: 'editor', resource: 'role'},
  {Command: RoutePush, id: 'hello.php', resource: 'route'},
  {Command: SnippetPush, id: '12', resource: 'snippet'},
  {Command: TaxonomyPush, id: 'genre', resource: 'taxonomy'},
] as const

let dir: string
const writes: string[] = []

async function run(Command: Runnable, flags: {dryRun: boolean}): Promise<unknown> {
  const isPage = Command === PagePush
  const cmd = new Command(isPage ? [] : [dir], fakeOclifConfig)
  silenceLogs(cmd as never)
  const write = async (path: string) => {
    writes.push(path)
    return {}
  }

  Object.assign(cmd, {
    dryRun: flags.dryRun,
    localConfig: {pages: {dir}, rootDir: dir},
    overwrite: false,
    siteConfig: makeEnv('staging', 'https://acme.com'),
    wpClient: {delete: write, get: vi.fn().mockResolvedValue([]), post: write, put: write},
    yes: true,
  })
  return cmd.run()
}

function stub(resource: string, local: ResourceState, remote: ResourceState): void {
  const provider = getResourceStateProvider(resource)
  vi.spyOn(provider, 'local').mockResolvedValue(local)
  vi.spyOn(provider, 'remote').mockImplementation(async () => new Map(remote))
}

describe.each(PUSHES)('$Command.name through the push plan ($id)', (entry) => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'push-plan-'))
    if ('file' in entry) writeFileSync(join(dir, entry.file.name), entry.file.text)
    writes.length = 0
    vi.mocked(readLastSeen).mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetFakeOclifConfig()
    rmSync(dir, {force: true, recursive: true})
  })

  it('previews an item the site already holds as unchanged', async () => {
    const item = new Map([[entry.id, {v: 1}]])
    stub(entry.resource, item, item)

    const result = (await run(entry.Command, {dryRun: true})) as {changes?: unknown}

    expect(result.changes).toContainEqual({id: entry.id, status: 'unchanged'})
  })

  it('refuses to overwrite a change made on the site since the last push, before any write', async () => {
    stub(entry.resource, new Map([[entry.id, 'mine']]), new Map([[entry.id, 'wp-admin']]))
    vi.mocked(readLastSeen).mockResolvedValue({keys: new Set([entry.id]), state: new Map([[entry.id, 'pushed']]), updatedAt: '2026-12-01T00:00:00.000Z'})

    await expect(run(entry.Command, {dryRun: false})).rejects.toThrow(/outside Loopress .*would overwrite: .*--overwrite/u)
    expect(writes).toEqual([])
  })
})
