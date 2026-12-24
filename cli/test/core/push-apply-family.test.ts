import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen, writeLastSeen} from '../../src/adapters/state/last-seen.js'
import {sendSiteSnapshot} from '../../src/adapters/state/site-snapshots.js'
import {writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import AcfPush from '../../src/commands/acf/push.js'
import BlockPush from '../../src/commands/block/push.js'
import CptPush from '../../src/commands/cpt/push.js'
import MenuPush from '../../src/commands/menu/push.js'
import MetaPush from '../../src/commands/meta/push.js'
import OptionPush from '../../src/commands/option/push.js'
import PatternPush from '../../src/commands/pattern/push.js'
import RolePush from '../../src/commands/role/push.js'
import TaxonomyPush from '../../src/commands/taxonomy/push.js'
import ThemeStylePush from '../../src/commands/theme/style/push.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {startDeploymentCollector, stopDeploymentCollector} from '../../src/core/push-command.js'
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
vi.mock('../../src/adapters/state/snapshot-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  writeSnapshot: vi.fn(),
}))
vi.mock('../../src/adapters/state/site-snapshots.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readSnapshotWithSite: vi.fn().mockRejectedValue(new Error('none')),
  sendSiteSnapshot: vi.fn(),
}))
vi.mock('../../src/resources/theme-style/format.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getActiveThemeGlobalStyles: vi.fn().mockResolvedValue({id: 1, stylesheet: 'tt'}),
}))

type Runnable = new (argv: string[], config: typeof fakeOclifConfig) => {run(): Promise<unknown>}

const blockJson = (slug: string) => `{"name":"loopress/${slug}"}`
const blockFiles = (slug: string) => ({'block.json': blockJson(slug), 'render.php': '<?php\n'})

// Every moved push writes through the one apply of PushCommand (applyPush): only the items the
// plan does not find unchanged, after the read its rollback snapshot pairs with, then the snapshot,
// then last-seen. A push that fails partway names what it wrote, what failed and the restore point.
// Breaking one of those steps fails every resource here, not one. `changed`/`unchanged`: the ids
// of two items in `files`, `match` finds the changed one in the write it causes.
const PUSHES: Array<{
  changed: string
  Command: Runnable
  commandId?: string
  files: Record<string, string>
  match: string
  resource: string
  unchanged?: {id: string; site: unknown}
}> = [
  {changed: 'field-groups/group_aaa', Command: AcfPush, files: {'field-groups/group_aaa.json': '{"key":"group_aaa"}', 'field-groups/group_bbb.json': '{"key":"group_bbb"}'}, match: 'group_aaa', resource: 'acf', unchanged: {id: 'field-groups/group_bbb', site: 1}},
  {changed: 'aaa', Command: BlockPush, files: {'aaa/block.json': blockJson('aaa'), 'aaa/render.php': '<?php\n', 'bbb/block.json': blockJson('bbb'), 'bbb/render.php': '<?php\n'}, match: 'aaa', resource: 'block', unchanged: {id: 'bbb', site: blockFiles('bbb')}},
  {changed: 'aaa', Command: CptPush, files: {'aaa.json': '{}', 'bbb.json': '{}'}, match: 'aaa', resource: 'cpt', unchanged: {id: 'bbb', site: 1}},
  {changed: 'menu/aaa', Command: MenuPush, files: {'aaa.json': '{"slug":"aaa","name":"A","items":[]}', 'bbb.json': '{"slug":"bbb","name":"B","items":[]}'}, match: 'aaa', resource: 'menu', unchanged: {id: 'menu/bbb', site: 1}},
  {changed: 'aaa', Command: MetaPush, files: {'aaa.json': '{}', 'bbb.json': '{}'}, match: 'aaa', resource: 'meta', unchanged: {id: 'bbb', site: 1}},
  {changed: 'aaa', Command: OptionPush, files: {'aaa.json': '{"name":"aaa","autoload":"yes","value":"x"}', 'bbb.json': '{"name":"bbb","autoload":"yes","value":"x"}'}, match: 'aaa', resource: 'option', unchanged: {id: 'bbb', site: 1}},
  {changed: 'aaa', Command: PatternPush, files: {'aaa.html': '<p>a</p>\n', 'bbb.html': '<p>b</p>\n'}, match: 'aaa', resource: 'pattern', unchanged: {id: 'bbb', site: 1}},
  {changed: 'aaa', Command: RolePush, files: {'aaa.json': '{}', 'bbb.json': '{}'}, match: 'aaa', resource: 'role', unchanged: {id: 'bbb', site: 1}},
  {changed: 'aaa', Command: TaxonomyPush, files: {'aaa.json': '{}', 'bbb.json': '{}'}, match: 'aaa', resource: 'taxonomy', unchanged: {id: 'bbb', site: 1}},
  {changed: 'tt', Command: ThemeStylePush, commandId: 'theme:style:push', files: {'tt-global-styles.json': '{"settings":{},"styles":{}}'}, match: 'global-styles', resource: 'theme-style'},
]

let dir: string
let events: string[]
let pushLog: unknown[]
let siteWritten: boolean

function write(failOn?: string) {
  return async (path: string, body?: unknown) => {
    if (path === 'loopress/v1/pushes') {
      pushLog.push(body)
      return {}
    }

    const call = `write ${path} ${JSON.stringify(body)}`
    if (failOn !== undefined && call.includes(failOn)) throw new Error('boom')
    events.push(call)
    siteWritten = true
    return {warnings: []}
  }
}

function makeCommand({Command, commandId, resource}: (typeof PUSHES)[number], failOn?: string) {
  const cmd = new Command([dir], fakeOclifConfig)
  silenceLogs(cmd as never)
  Object.assign(cmd, {
    dryRun: false,
    id: commandId ?? `${resource}:push`,
    localConfig: {rootDir: dir},
    overwrite: false,
    siteConfig: makeEnv('staging', 'https://acme.com'),
    wpClient: {delete: write(failOn), get: vi.fn().mockResolvedValue([]), post: write(failOn), put: write(failOn)},
    yes: true,
  })
  return cmd
}

// The site holds an older `changed` and the same `unchanged`; after a write it holds the files.
function stub(entry: (typeof PUSHES)[number]): void {
  const local: ResourceState = new Map([[entry.changed, 1]])
  const before: ResourceState = new Map([[entry.changed, 0]])
  if (entry.unchanged) {
    local.set(entry.unchanged.id, entry.unchanged.site)
    before.set(entry.unchanged.id, entry.unchanged.site)
  }

  const provider = getResourceStateProvider(entry.resource)
  vi.spyOn(provider, 'local').mockResolvedValue(local)
  vi.spyOn(provider, 'remote').mockImplementation(async () => {
    events.push('read')
    return new Map(siteWritten ? local : before)
  })
  vi.mocked(readLastSeen).mockResolvedValue({keys: new Set(before.keys()), state: new Map(before), updatedAt: '2026-12-01T00:00:00.000Z'})
}

describe.each(PUSHES)('$resource push through the one apply', (entry) => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'push-apply-'))
    for (const [name, text] of Object.entries(entry.files)) {
      mkdirSync(dirname(join(dir, name)), {recursive: true})
      writeFileSync(join(dir, name), text)
    }

    events = []
    pushLog = []
    siteWritten = false
    vi.mocked(sendSiteSnapshot).mockClear()
    vi.mocked(writeSnapshot).mockImplementation(async () => {
      events.push('snapshot')
      return '42'
    })
    vi.mocked(writeLastSeen).mockImplementation(async () => {
      events.push('last-seen')
    })
    stub(entry)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetFakeOclifConfig()
    rmSync(dir, {force: true, recursive: true})
  })

  it('writes only what the plan changes, after the read, then the snapshot, then last-seen', async () => {
    await makeCommand(entry).run()

    const writes = events.filter((event) => event.startsWith('write '))
    expect(writes).toHaveLength(1)
    const first = writes[0] ?? ''
    expect(first).toContain(entry.match)
    expect(events.indexOf('read')).toBeLessThan(events.indexOf(first))
    expect(events.slice(events.indexOf(first) + 1)).toEqual(['read', 'snapshot', 'last-seen'])
  })

  // A rollback from CI or a teammate's machine, and their outside-edit check, only have this copy.
  it('keeps the snapshot on the site too, with the state before and after the push', async () => {
    await makeCommand(entry).run()

    expect(sendSiteSnapshot).toHaveBeenCalledOnce()
    const sent = vi.mocked(sendSiteSnapshot).mock.calls[0]?.[1]
    expect(sent?.resource).toBe(entry.resource)
    expect(sent?.beforeState.get(entry.changed)).toBe(0)
    expect(sent?.afterState.get(entry.changed)).toBe(1)
  })

  // wp-admin names the last push, and warns before an edit of something a push manages.
  it('tells the site that a push finished, not one that failed', async () => {
    await makeCommand(entry).run()
    expect(pushLog).toEqual([{resource: entry.commandId ?? `${entry.resource}:push`}])

    siteWritten = false
    await expect(makeCommand(entry, entry.match).run()).rejects.toThrow()
    expect(pushLog).toHaveLength(1)
  })

  it('saves no snapshot when nothing was to write, even if the site changed meanwhile', async () => {
    const onSite = new Map(await getResourceStateProvider(entry.resource).local(dir, () => {}, {} as never))
    vi.mocked(readLastSeen).mockResolvedValue({keys: new Set(onSite.keys()), state: onSite, updatedAt: '2026-12-01T00:00:00.000Z'})
    // The block push compares its files itself.
    if (entry.resource === 'block') onSite.set(entry.changed, blockFiles(entry.changed))
    let reads = 0
    // Someone adds an item after the push read the site: not this push's change, so not its restore point.
    vi.mocked(getResourceStateProvider(entry.resource).remote).mockImplementation(async () => new Map(reads++ === 0 ? onSite : [...onSite, ['added-meanwhile', 1]]))
    const run = startDeploymentCollector()
    try {
      await makeCommand(entry).run()
    } finally {
      stopDeploymentCollector()
    }

    expect(events.filter((event) => event !== 'last-seen')).toEqual([])
    expect(sendSiteSnapshot).not.toHaveBeenCalled()
    // `lps push` sums the steps up as "Nothing to push".
    expect(run.inSync).toBe(1)
  })

  it('reports what was written, what failed and the restore point when a write fails', async () => {
    // Both items changed: the unchanged one fails, the other is written.
    const failing = entry.unchanged
    if (failing) {
      const before = new Map([[entry.changed, 0], [failing.id, 0]])
      vi.mocked(readLastSeen).mockResolvedValue({keys: new Set(before.keys()), state: before, updatedAt: '2026-12-01T00:00:00.000Z'})
      vi.mocked(getResourceStateProvider(entry.resource).remote).mockImplementation(async () => {
        events.push('read')
        return new Map([[entry.changed, siteWritten ? 1 : 0], [failing.id, 0]])
      })
    }

    const failingName = entry.resource === 'acf' ? 'group_bbb' : 'bbb'
    const cmd = makeCommand(entry, failing ? failingName : entry.match)
    await expect(cmd.run()).rejects.toThrow()

    const report = (cmd as unknown as {partialPush?: unknown}).partialPush
    expect(report).toEqual(failing ? {failed: [failing.id], restorePoint: '42', written: [entry.changed]} : {failed: [entry.changed], restorePoint: null, written: []})
    const undo = failing ? `Written: ${entry.changed}, failed: ${failing.id}. Restore point: snapshot 42, undo with` : `Written: nothing, failed: ${entry.changed}. No restore point was saved by this push.`
    expect((cmd as unknown as {warn: unknown}).warn).toHaveBeenCalledWith(expect.stringContaining(undo))
    expect((cmd as unknown as {toErrorJson(error: unknown): unknown}).toErrorJson(new Error('x'))).toMatchObject({partialPush: report})
  })
})
