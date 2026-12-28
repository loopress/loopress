import {createHash} from 'node:crypto'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {writeSnapshot} from '../../src/adapters/state/snapshot-store.js'
import AppRm from '../../src/commands/app/rm.js'
import BlockRm from '../../src/commands/block/rm.js'
import CptRm from '../../src/commands/cpt/rm.js'
import OptionRm from '../../src/commands/option/rm.js'
import ApiRm from '../../src/commands/route/rm.js'
import SnippetRm from '../../src/commands/snippet/rm.js'
import {type ResourceState} from '../../src/core/diff-state.js'
import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn().mockResolvedValue(true)}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => false}))
vi.mock('../../src/adapters/state/snapshot-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  writeSnapshot: vi.fn().mockResolvedValue('1'),
}))

// One fake site per run: `present` is what the provider reads, `delete` takes the item away.
const site = vi.hoisted(() => ({present: new Set<string>()}))
vi.mock('../../src/core/resource-state.js', async (importOriginal) => {
  const original = await importOriginal<{getResourceStateProvider: (resource: string) => ResourceStateProvider}>()
  return {
    ...original,
    getResourceStateProvider: (resource: string) => ({
      ...original.getResourceStateProvider(resource),
      remote: async () => new Map([...site.present].map((id) => [id, {id}])) as ResourceState,
    }),
  }
})

type Internals = {dryRun: boolean; siteConfig: unknown; wpClient: unknown; yes: boolean}

function setup(Command: new (argv: string[], config: typeof fakeOclifConfig) => {run(): Promise<unknown>}, argv: string[], wp: Record<string, unknown>, dryRun = false) {
  const cmd = new Command(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd as never)
  const internals = cmd as unknown as Internals
  internals.dryRun = dryRun
  internals.yes = true
  internals.siteConfig = makeEnv('staging', 'https://acme.com')
  internals.wpClient = {post: vi.fn().mockResolvedValue({}), ...wp}
  return {cmd, logs, wp: internals.wpClient as {post: ReturnType<typeof vi.fn>}}
}

const cases = [
  {argv: ['book'], Command: CptRm, id: 'book', resource: 'cpt'},
  {argv: ['hello'], Command: ApiRm, id: 'hello', resource: 'route'},
  {argv: ['hero'], Command: BlockRm, id: 'hero', resource: 'block'},
  {argv: ['12'], Command: SnippetRm, id: '12', resource: 'snippet'},
]

describe.each(cases)('$resource rm snapshot', ({argv, Command, id, resource}) => {
  beforeEach(() => {
    vi.mocked(writeSnapshot).mockClear()
    site.present = new Set([id, 'other'])
  })

  it('saves the state before and after the deletion, then says how to undo it', async () => {
    const {cmd, logs, wp} = setup(Command, argv, {
      delete: vi.fn().mockImplementation(async () => {
        site.present.delete(id)
        return {}
      }),
    })

    await cmd.run()

    const options = vi.mocked(writeSnapshot).mock.calls[0]?.[0]
    expect(options?.resource).toBe(resource)
    expect(new Set(options?.beforeState.keys())).toEqual(new Set([id, 'other']))
    expect([...(options?.afterState.keys() ?? [])]).toEqual(['other'])
    expect(wp.post).toHaveBeenCalledWith('loopress/v1/snapshots', expect.objectContaining({resource}))
    expect(logs.log).toHaveBeenLastCalledWith(`Undo with \`lps ${resource} rollback\`.`)
  })

  it('takes no snapshot on a dry run', async () => {
    const del = vi.fn()
    site.present = new Set([id])
    const {cmd, logs} = setup(Command, argv, {delete: del, get: vi.fn().mockResolvedValue([{id: Number(id)}])}, true)

    await cmd.run()

    expect(del).not.toHaveBeenCalled()
    expect(writeSnapshot).not.toHaveBeenCalled()
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Undo with'))
  })

  it('fails on a dry run for an item the site does not hold', async () => {
    site.present = new Set()
    // A list is empty, a single item (`/snippets/12`) is a 404.
    const get = vi.fn(async (path: string) => {
      if (path.endsWith(`/${id}`)) throw new Error('not found', {cause: {response: {statusCode: 404}}})
      return []
    })
    const {cmd, logs} = setup(Command, argv, {delete: vi.fn(), get}, true)

    await expect(cmd.run()).rejects.toThrow(`${id} is not on https://acme.com.`)

    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Would remove'))
  })

  it('deletes nothing when the state cannot be read', async () => {
    const del = vi.fn()
    const {cmd} = setup(Command, argv, {delete: del})
    site.present = undefined as never

    await expect(cmd.run()).rejects.toThrow('nothing was removed')
    expect(del).not.toHaveBeenCalled()
  })
})

describe('option rm snapshot', () => {
  beforeEach(() => {
    vi.mocked(writeSnapshot).mockClear()
    site.present = new Set()
  })

  it('snapshots an option that is not tracked in the repo', async () => {
    let deleted = false
    const {cmd, logs} = setup(OptionRm, ['blogname'], {
      delete: vi.fn().mockImplementation(async () => {
        deleted = true
        return {}
      }),
      get: vi.fn().mockImplementation(async () => {
        if (deleted) throw new Error('gone', {cause: {response: {statusCode: 404}}})
        return {autoload: 'yes', value: 'My site'}
      }),
    })

    await cmd.run()

    const options = vi.mocked(writeSnapshot).mock.calls[0]?.[0]
    expect(options?.beforeState.get('blogname')).toEqual({autoload: 'yes', value: 'My site'})
    expect(options?.afterState.has('blogname')).toBe(false)
    expect(logs.log).toHaveBeenLastCalledWith('Undo with `lps option rollback`.')
  })
})

describe('app rm snapshot', () => {
  beforeEach(() => {
    vi.mocked(writeSnapshot).mockClear()
  })

  it('keeps the files of the committed build so that a rollback can upload them', async () => {
    let deleted = false
    const manifest = {buildId: 'b1', entry: {scripts: [], styles: []}, files: [{path: 'app.js', sha256: createHash('sha256').update('code').digest('hex')}], mountSelector: '#root', routing: 'hash'}
    const {cmd, logs} = setup(AppRm, ['search'], {
      delete: vi.fn().mockImplementation(async () => {
        deleted = true
        return {}
      }),
      get: vi.fn().mockImplementation(async (path: string) => {
        if (path === 'loopress/v1/apps') return deleted ? [] : [{committed: true, name: 'search'}]
        if (path.endsWith('/manifest')) return manifest
        return {content: 'Y29kZQ=='}
      }),
    })

    await cmd.run()

    const options = vi.mocked(writeSnapshot).mock.calls[0]?.[0]
    expect(options?.beforeState.has('search')).toBe(true)
    expect(options?.afterState.has('search')).toBe(false)
    expect(options?.payload).toEqual({bundles: {search: {after: {buildId: '', files: {}}, before: {buildId: 'b1', files: {'app.js': 'Y29kZQ=='}}}}})
    expect(logs.log).toHaveBeenLastCalledWith('Undo with `lps app rollback`.')
  })
})
