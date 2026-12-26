import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type ResourceStateProvider} from '../../src/core/resource-state.js'
import {applyRm, type RmContext} from '../../src/core/rm-apply.js'
import {makeEnv} from '../helpers/project-fixtures.js'

const prompt = vi.hoisted(() => ({confirm: vi.fn(), interactive: false}))
vi.mock('@inquirer/prompts', () => ({confirm: prompt.confirm}))
vi.mock('../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => prompt.interactive}))

type Item = Parameters<typeof applyRm>[1]

const sent = vi.fn(async (_url: string, _body: Record<string, unknown>) => ({}))
const provider = (): ResourceStateProvider => {
  const reads = [new Map([['a', 1]]), new Map()]
  return {dirKind: 'option', local: async () => new Map(), remote: async () => reads.shift() ?? new Map(), resource: 'option', title: 'Options'}
}

describe('applyRm', () => {
  let rootDir: string
  let logs: string[]
  const remove = vi.fn(async () => true)

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-rm-apply-'))
    logs = []
    remove.mockClear()
    sent.mockClear()
    prompt.confirm.mockReset()
    prompt.interactive = false
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  async function apply(item: Partial<Item> = {}, overrides: Partial<RmContext> = {}): ReturnType<typeof applyRm> {
    const siteConfig = makeEnv('staging', 'https://acme.com')
    const wp = {post: sent} as unknown as RmContext['wp']
    const ctx: RmContext = {
      dryRun: false,
      error(message) {
        throw new Error(message)
      },
      localConfig: {},
      log(message) {
        logs.push(message)
      },
      requestedEnv: undefined,
      rootDir,
      siteConfig,
      siteSnapshots: () => ({siteConfig, warn() {/* nothing to warn about */}, wp}) as unknown as ReturnType<RmContext['siteSnapshots']>,
      warn(message) {
        logs.push(`warning: ${message}`)
      },
      wp,
      yes: false,
      ...overrides,
    }
    return applyRm(ctx, {dryRun: 'Would remove a', id: 'a', provider: provider(), question: 'Remove a?', refusal: 'Removing a needs --yes.', remove, removed: 'Removed a.', ...item})
  }

  it('says what a dry run would remove, and stops', async () => {
    expect(await apply({}, {dryRun: true})).toEqual({removed: false, status: 'dry-run'})
    expect(logs).toEqual(['Would remove a'])
    expect(remove).not.toHaveBeenCalled()
  })

  it('refuses outside a terminal with the reason of the resource', async () => {
    await expect(apply()).rejects.toEqual(new Error('Removing a needs --yes.'))
    expect(remove).not.toHaveBeenCalled()
  })

  it('asks before it removes from production', async () => {
    prompt.interactive = true
    prompt.confirm.mockResolvedValue(false)

    await expect(apply({}, {siteConfig: {...makeEnv('production', 'https://acme.com'), type: 'production'}})).rejects.toThrow('Aborted.')

    expect(prompt.confirm).toHaveBeenCalledExactlyOnceWith({default: true, message: 'Remove from production (https://acme.com)?'})
    expect(remove).not.toHaveBeenCalled()
  })

  it('removes with no question for a resource that has no refusal', async () => {
    expect(await apply({refusal: undefined})).toEqual({removed: true, status: 'success'})
    expect(logs).toEqual(['Removed a.', 'Undo with `lps option rollback`.'])
  })

  it('asks in a terminal, no by default', async () => {
    prompt.interactive = true
    prompt.confirm.mockResolvedValue(false)

    expect(await apply()).toEqual({removed: false, status: 'aborted'})
    expect(prompt.confirm).toHaveBeenCalledExactlyOnceWith({default: false, message: 'Remove a?'})
    expect(logs).toEqual(['Aborted.'])
    expect(remove).not.toHaveBeenCalled()
  })

  it('sends the site the states around the removal, with the extra data a restore needs', async () => {
    await apply({payload: async (before) => ({count: before.size})}, {yes: true})

    expect(sent).toHaveBeenCalledExactlyOnceWith('loopress/v1/snapshots', expect.objectContaining({after: {}, before: {a: 1}, payload: {count: 1}, resource: 'option'}))
  })

  it('sends no extra data when the resource has none', async () => {
    await apply({}, {yes: true})

    expect(Object.keys(sent.mock.calls[0]?.[1] ?? {})).not.toContain('payload')
  })
})
