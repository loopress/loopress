import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {runLps} from '../../src/lib/run-lps.js'
import {runMutatingTool} from '../../src/lib/mutating-tool.js'
import {registerRollbackTool} from '../../src/lib/resource-tools.js'
import {createSnapshot, removeSnapshot, writeBack} from '../../src/lib/snapshot.js'

vi.mock('../../src/lib/run-lps.js', () => ({runLps: vi.fn()}))
vi.mock('../../src/lib/snapshot.js', () => ({
  createSnapshot: vi.fn(),
  removeSnapshot: vi.fn(),
  writeBack: vi.fn(async () => ({conflicts: [], copied: []})),
}))

const mockedRunLps = vi.mocked(runLps)
const mockedCreateSnapshot = vi.mocked(createSnapshot)
const mockedRemoveSnapshot = vi.mocked(removeSnapshot)
const mockedWriteBack = vi.mocked(writeBack)

type LpsReply = Awaited<ReturnType<typeof runLps>>

// `lps status` answers which environment a call would change (see resolveTarget); every other
// run takes the next reply queued by the test.
let statusReply: LpsReply
let queued: LpsReply[]
const STAGING: LpsReply = {data: {environment: 'staging', environmentType: 'staging'}, ok: true}

const OUTSIDE = join(tmpdir(), 'somewhere-else')
const SNAP = '/tmp/loopress-mcp-test-snapshot'

type ToolHandler = (input: Record<string, unknown>) => Promise<{content: Array<{text: string}>; isError: boolean}>

// Mirrors resource-tools.test.ts's fakeServer(): captures the handler `registerRollbackTool`
// registers, without needing a real McpServer.
function fakeServer() {
  const tools = new Map<string, ToolHandler>()
  const server = {
    registerTool(name: string, _def: unknown, handler: ToolHandler) {
      tools.set(name, handler)
    },
  }
  return {server: server as never, tools}
}

describe('runMutatingTool', () => {
  beforeEach(() => {
    statusReply = STAGING
    queued = []
    mockedRunLps.mockReset().mockImplementation(async (args) => (args[0] === 'status' ? statusReply : (queued.shift() ?? {data: {}, ok: true})))
    mockedRemoveSnapshot.mockReset()
    mockedCreateSnapshot.mockReset().mockResolvedValue(SNAP)
  })

  it('names the environment and its site, in the dry run and once applied, even when the call names none', async () => {
    statusReply = {data: {environment: 'local', environmentType: 'local', url: 'http://site.test'}, ok: true}

    const preview = await runMutatingTool('option_push', ['option', 'push'])
    expect(preview).toMatchObject({environment: 'local', status: 'dryRun', url: 'http://site.test'})

    const applied = await runMutatingTool('option_push', ['option', 'push'], preview.confirmation)
    expect(applied).toMatchObject({environment: 'local', status: 'applied', url: 'http://site.test'})
  })

  it('refuses production when the plan would uninstall, without running it', async () => {
    statusReply = {data: {environment: 'production', environmentType: 'production'}, ok: true}

    const result = await runMutatingTool('plugin_push', ['plugin', 'push', '--env', 'production', '--yes'])

    expect(result.error?.name).toBe('PRODUCTION_BLOCKED')
    expect(mockedRunLps.mock.calls.filter(([args]) => args[0] === 'plugin')).toEqual([])
  })

  it('refuses a confirmation when what would be uninstalled changed since the preview', async () => {
    const args = ['plugin', 'push', '--env', 'staging', '--yes']
    queued.push({data: {removed: ['hello-dolly'], status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('plugin_push', args)
    queued.push({data: {removed: ['hello-dolly', 'akismet'], status: 'dry-run'}, ok: true})

    const result = await runMutatingTool('plugin_push', args, preview.confirmation)

    expect(result.error?.name).toBe('STALE_PREVIEW')
    expect(mockedRunLps).not.toHaveBeenCalledWith(args, expect.anything())
  })

  it('resolves the target of a confirmed call from the snapshot it runs from', async () => {
    const preview = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'])
    mockedRunLps.mockClear()

    await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'], preview.confirmation)

    expect(mockedRunLps).toHaveBeenCalledWith(['status', '--env', 'staging'], {cwd: SNAP})
  })

  it('refuses a confirmed call when the environment points at another site since the preview', async () => {
    statusReply = {data: {environment: 'staging', environmentType: 'staging', url: 'http://first.test'}, ok: true}
    const preview = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'])
    statusReply = {data: {environment: 'staging', environmentType: 'staging', url: 'http://second.test'}, ok: true}

    const result = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'], preview.confirmation)

    expect(result.error?.name).toBe('STALE_PREVIEW')
    expect(mockedRunLps).not.toHaveBeenCalledWith(['option', 'push', '--env', 'staging'], expect.anything())
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('without a confirmation, runs a --dry-run preview from a fresh snapshot and returns a token', async () => {
    queued.push({data: {pushed: ['a'], status: 'dry-run'}, ok: true})

    const result = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'])

    expect(mockedCreateSnapshot).toHaveBeenCalledTimes(1)
    expect(mockedRunLps).toHaveBeenCalledTimes(2)
    expect(mockedRunLps).toHaveBeenCalledWith(['snippet', 'push', '--env', 'staging', '--dry-run'], {cwd: SNAP})
    expect(result.status).toBe('dryRun')
    expect(result.dryRun).toEqual({pushed: ['a'], status: 'dry-run'})
    expect(result.confirmation).toEqual(expect.any(String))
    // The agent is told until when: a date to come.
    expect(Date.parse(result.expiresAt ?? '')).toBeGreaterThan(Date.now())
  })

  it('refuses a path outside the working directory at the dry run, before any snapshot', async () => {
    const result = await runMutatingTool('snippet_push', ['snippet', 'push', OUTSIDE, '--env', 'staging'])

    expect(result.status).toBe('error')
    expect(result.error?.name).toBe('PATH_OUTSIDE_WORKING_DIRECTORY')
    expect(result.error?.message).toContain(OUTSIDE)
    expect(result.error?.message).toContain('lps')
    expect(mockedCreateSnapshot).not.toHaveBeenCalled()
  })

  it('refuses an environment of type production, whatever its name, touching nothing', async () => {
    statusReply = {data: {environment: 'live', environmentType: 'production'}, ok: true}

    const result = await runMutatingTool('option_push', ['option', 'push', '--env', 'live'])

    expect(result.status).toBe('error')
    expect(result.error?.name).toBe('PRODUCTION_BLOCKED')
    expect(mockedRunLps).toHaveBeenCalledOnce()
    expect(mockedRunLps).toHaveBeenCalledWith(['status', '--env', 'live'])
    expect(mockedCreateSnapshot).not.toHaveBeenCalled()
  })

  it('allows an environment named production when its type is not production', async () => {
    statusReply = {data: {environment: 'production', environmentType: 'staging'}, ok: true}
    queued.push({data: {status: 'dry-run'}, ok: true})

    const result = await runMutatingTool('option_push', ['option', 'push', '--env', 'production'])

    expect(result.status).toBe('dryRun')
  })

  it('refuses an environment with no type, as it might be production', async () => {
    statusReply = {data: {environment: 'staging'}, ok: true}

    const result = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'])

    expect(result.error?.name).toBe('UNRESOLVED_ENVIRONMENT')
    expect(result.error?.message).toContain('no type')
    expect(mockedCreateSnapshot).not.toHaveBeenCalled()
  })

  it('without --env, pins the active environment from `lps status` into the previewed and applied args', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('hook_rm', ['hook', 'rm', 'hello', '--yes'])

    expect(mockedRunLps).toHaveBeenNthCalledWith(1, ['status'])
    expect(mockedRunLps).toHaveBeenNthCalledWith(2, ['hook', 'rm', 'hello', '--yes', '--env', 'staging', '--dry-run'], {cwd: SNAP})
    expect(preview.status).toBe('dryRun')

    // The confirmed call reuses the pinned args and still
    // targets staging even if the active environment was switched in between.
    queued.push({data: {status: 'dry-run'}, ok: true})
    queued.push({data: {status: 'success'}, ok: true})
    await runMutatingTool('hook_rm', ['hook', 'rm', 'hello', '--yes'], preview.confirmation)

    expect(mockedRunLps).toHaveBeenCalledTimes(5)
    expect(mockedRunLps).toHaveBeenLastCalledWith(['hook', 'rm', 'hello', '--yes', '--env', 'staging'], {cwd: SNAP})
  })

  it('without --env, refuses when the active environment is of type production, touching nothing', async () => {
    statusReply = {data: {environment: 'live', environmentType: 'production'}, ok: true}

    const result = await runMutatingTool('hook_rm', ['hook', 'rm', 'hello', '--yes'])

    expect(result.status).toBe('error')
    expect(result.error?.name).toBe('PRODUCTION_BLOCKED')
    expect(mockedCreateSnapshot).not.toHaveBeenCalled()
    expect(mockedRunLps).toHaveBeenCalledTimes(1)
  })

  it('without --env, refuses when no environment resolves, passing on the status note', async () => {
    statusReply = {data: {note: 'No project configured.'}, ok: true}

    const result = await runMutatingTool('snippet_push', ['snippet', 'push'])

    expect(result.status).toBe('error')
    expect(result.error?.name).toBe('UNRESOLVED_ENVIRONMENT')
    expect(result.error?.message).toContain('No project configured.')
    expect(mockedCreateSnapshot).not.toHaveBeenCalled()
  })

  it('without --env, surfaces a failed status lookup as an error', async () => {
    statusReply = {error: {message: 'boom', name: 'Error'}, ok: false}

    const result = await runMutatingTool('snippet_push', ['snippet', 'push'])

    expect(result).toEqual({error: {message: 'boom', name: 'Error'}, status: 'error'})
    expect(mockedCreateSnapshot).not.toHaveBeenCalled()
  })

  it('surfaces a preview failure as an error result, minting no token and dropping the snapshot', async () => {
    queued.push({error: {message: 'No credentials configured', name: 'Error'}, ok: false})

    const result = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'])

    expect(result).toEqual({error: {message: 'No credentials configured', name: 'Error'}, status: 'error'})
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('applies from the snapshot captured at preview time, then removes it', async () => {
    queued.push({data: {pushed: ['a'], status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('snippet_push', ['snippet', 'push', 'demo/snippets', '--env', 'staging'])

    // Revalidation re-runs the same dry-run; an unchanged environment reports the same preview.
    queued.push({data: {pushed: ['a'], status: 'dry-run'}, ok: true})
    queued.push({data: {pushed: ['a'], status: 'success'}, ok: true})
    const applied = await runMutatingTool('snippet_push', ['snippet', 'push', 'demo/snippets', '--env', 'staging'], preview.confirmation)

    expect(mockedRunLps).toHaveBeenLastCalledWith(['snippet', 'push', 'demo/snippets', '--env', 'staging'], {cwd: SNAP})
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
    expect(applied).toEqual({environment: 'staging', result: {pushed: ['a'], status: 'success'}, status: 'applied'})
    expect(mockedWriteBack).toHaveBeenCalledWith(SNAP)
  })

  it('copies back what a failed apply wrote (its rollback point under .loopress/), then removes the copy', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'])
    queued.push({data: {status: 'dry-run'}, ok: true})
    queued.push({error: {message: '1 option failed to push.', name: 'ExecError'}, ok: false})
    mockedWriteBack.mockClear()
    const applied = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'], preview.confirmation)

    expect(applied.status).toBe('error')
    expect(applied.error?.message).toBe('1 option failed to push.')
    expect(mockedWriteBack).toHaveBeenCalledWith(SNAP)
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('tells the agent what a push that stopped partway wrote, and the snapshot that undoes it', async () => {
    const partialPush = {failed: ['blogdescription'], restorePoint: '1732000000000', written: ['blogname']}
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'])
    queued.push({data: {status: 'dry-run'}, ok: true})
    queued.push({error: {message: '1 option failed to push.', name: 'Error'}, ok: false, partialPush})

    const applied = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'], preview.confirmation)

    expect(applied).toEqual({error: {message: '1 option failed to push.', name: 'Error'}, partialPush, status: 'error'})
  })

  it('shows the warnings of the dry run, and applies even when they changed since', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true, warnings: ['Changed since the last push (4 minutes ago).']})
    const preview = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'])
    expect(preview).toMatchObject({dryRun: {status: 'dry-run'}, status: 'dryRun', warnings: ['Changed since the last push (4 minutes ago).']})

    queued.push({data: {status: 'dry-run'}, ok: true, warnings: ['Changed since the last push (5 minutes ago).']})
    queued.push({data: {status: 'success'}, ok: true, warnings: ['No rollback snapshot was saved.']})
    const applied = await runMutatingTool('option_push', ['option', 'push', '--env', 'staging'], preview.confirmation)

    expect(applied).toEqual({environment: 'staging', result: {status: 'success'}, status: 'applied', warnings: ['No rollback snapshot was saved.']})
  })

  it('says what changed when the preview is stale', async () => {
    queued.push({data: {changes: []}, ok: true})
    const preview = await runMutatingTool('option_push', ['option', 'push'])
    queued.push({data: {changes: ['blogname']}, ok: true, warnings: ['blogname changed on the site.']})

    const result = await runMutatingTool('option_push', ['option', 'push'], preview.confirmation)

    expect(result).toMatchObject({error: {name: 'STALE_PREVIEW'}, warnings: ['blogname changed on the site.']})
  })

  it('gives the warnings of a failed run, at each step', async () => {
    const error = {message: '1 option failed to push.', name: 'Error'}
    const failure: LpsReply = {error, ok: false, warnings: ['Failed to push blogname: refused']}
    const expected = {error, status: 'error', warnings: ['Failed to push blogname: refused']}
    const args = ['option', 'push', '--env', 'staging']

    queued.push(failure)
    expect(await runMutatingTool('option_push', args)).toEqual(expected)

    for (const replies of [[failure], [{data: {}, ok: true} as LpsReply, failure]]) {
      queued.push({data: {}, ok: true})
      const {confirmation} = await runMutatingTool('option_push', args)
      queued.push(...replies)
      expect(await runMutatingTool('option_push', args, confirmation)).toEqual(expected)
    }
  })

  it('keeps the copy and says why when what the command wrote could not be copied back', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'])
    queued.push({data: {status: 'dry-run'}, ok: true})
    queued.push({data: {status: 'success'}, ok: true})
    mockedWriteBack.mockRejectedValueOnce(new Error('disk full'))
    const applied = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'], preview.confirmation)

    expect(applied).toEqual({environment: 'staging', result: {status: 'success'}, status: 'applied', writebackError: 'disk full', writebackSnapshot: SNAP})
    // The only copy of the command's output.
    expect(mockedRemoveSnapshot).not.toHaveBeenCalled()
  })

  it('refuses a confirmed call when the environment type can no longer be read', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('hook_rm', ['hook', 'rm', 'hello', '--yes', '--env', 'staging'])

    statusReply = {error: {message: 'Environment "staging" not found', name: 'Error'}, ok: false}
    queued.push({data: {status: 'dry-run'}, ok: true})
    const applied = await runMutatingTool('hook_rm', ['hook', 'rm', 'hello', '--yes', '--env', 'staging'], preview.confirmation)

    expect(applied).toEqual({error: {message: 'Environment "staging" not found', name: 'Error'}, status: 'error'})
    expect(mockedRunLps).not.toHaveBeenCalledWith(['hook', 'rm', 'hello', '--yes', '--env', 'staging'], {cwd: SNAP})
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('reports files it could not copy back to the project', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'])
    queued.push({data: {status: 'dry-run'}, ok: true})
    queued.push({data: {status: 'success'}, ok: true})
    mockedWriteBack.mockResolvedValueOnce({conflicts: ['snippets/5-a.json'], copied: []})
    const applied = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'], preview.confirmation)

    expect(applied.status).toBe('applied')
    expect(applied.writebackConflicts).toEqual(['snippets/5-a.json'])
    // The output that did not reach the project stays on disk.
    expect(applied.writebackSnapshot).toBe(SNAP)
    expect(mockedRemoveSnapshot).not.toHaveBeenCalled()
  })

  it('refuses a confirmed call when the environment became production since the preview', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('hook_rm', ['hook', 'rm', 'hello', '--yes', '--env', 'staging'])

    statusReply = {data: {environment: 'staging', environmentType: 'production'}, ok: true}
    queued.push({data: {status: 'dry-run'}, ok: true})
    const applied = await runMutatingTool('hook_rm', ['hook', 'rm', 'hello', '--yes', '--env', 'staging'], preview.confirmation)

    expect(applied.status).toBe('error')
    expect(mockedRunLps).not.toHaveBeenCalledWith(['hook', 'rm', 'hello', '--yes', '--env', 'staging'], {cwd: SNAP})
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('a file swapped between preview and confirm cannot change the push: apply reads the same frozen tree', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('route_push', ['route', 'push', '--env', 'staging'])
    const previewCwd = mockedRunLps.mock.calls[1][1]?.cwd

    queued.push({data: {status: 'dry-run'}, ok: true})
    queued.push({data: {status: 'success'}, ok: true})
    await runMutatingTool('route_push', ['route', 'push', 'attacker-controlled-path'], preview.confirmation)
    const revalidationCwd = mockedRunLps.mock.calls[2][1]?.cwd
    const applyCwd = mockedRunLps.mock.calls[4][1]?.cwd

    expect(previewCwd).toBe(SNAP)
    expect(revalidationCwd).toBe(SNAP)
    expect(applyCwd).toBe(SNAP)
    expect(mockedRunLps).toHaveBeenLastCalledWith(['route', 'push', '--env', 'staging'], {cwd: SNAP})
  })

  it('forwards options (e.g. a longer timeoutMs) to the preview, revalidation, and apply calls', async () => {
    const options = {timeoutMs: 620_000}

    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('composer_push', ['composer', 'push', '--env', 'staging'], undefined, options)

    expect(mockedRunLps).toHaveBeenLastCalledWith(['composer', 'push', '--env', 'staging', '--dry-run'], {cwd: SNAP, timeoutMs: 620_000})

    queued.push({data: {status: 'dry-run'}, ok: true})
    queued.push({data: {status: 'success'}, ok: true})
    await runMutatingTool('composer_push', ['composer', 'push', '--env', 'staging'], preview.confirmation, options)

    expect(mockedRunLps).toHaveBeenNthCalledWith(2, ['composer', 'push', '--env', 'staging', '--dry-run'], {cwd: SNAP, timeoutMs: 620_000})
    expect(mockedRunLps).toHaveBeenLastCalledWith(['composer', 'push', '--env', 'staging'], {cwd: SNAP, timeoutMs: 620_000})
  })

  it('rejects an invalid confirmation without calling lps again', async () => {
    const result = await runMutatingTool('snippet_push', ['snippet', 'push'], 'not-a-real-token')

    expect(mockedRunLps).not.toHaveBeenCalled()
    expect(result.status).toBe('error')
    expect(result.error?.name).toBe('INVALID_CONFIRM_TOKEN')
  })

  it('rejects the confirmed call and drops the snapshot when the remote state changed since the preview', async () => {
    queued.push({data: {drift: undefined, status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('snippet_rollback', ['snippet', 'rollback', '--env', 'staging', '--yes'])

    // Something else touched the environment between preview and confirm: the same dry-run now
    // reports drift it didn't report before.
    queued.push({
      data: {drift: {added: [], changed: ['9'], removed: []}, status: 'dry-run'},
      ok: true,
    })
    const applied = await runMutatingTool('snippet_rollback', ['snippet', 'rollback', '--env', 'staging', '--yes'], preview.confirmation)

    expect(applied.status).toBe('error')
    expect(applied.error?.name).toBe('STALE_PREVIEW')
    // Never reached the real (non-dry-run) apply call.
    expect(mockedRunLps).toHaveBeenCalledTimes(3)
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('surfaces a revalidation failure as an error result and drops the snapshot without applying', async () => {
    queued.push({data: {status: 'dry-run'}, ok: true})
    const preview = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'])

    queued.push({error: {message: 'Site unreachable', name: 'Error'}, ok: false})
    const applied = await runMutatingTool('snippet_push', ['snippet', 'push', '--env', 'staging'], preview.confirmation)

    expect(applied).toEqual({error: {message: 'Site unreachable', name: 'Error'}, status: 'error'})
    expect(mockedRunLps).toHaveBeenCalledTimes(3)
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  // Through the real registerRollbackTool handler (not runMutatingTool called directly), so this
  // also exercises rollback tool registration and its argv construction (buildArgs + --yes), not
  // just the shared revalidation mechanism the tests above cover in isolation.
  it('a registered rollback tool refuses its confirmed call when drift reappears between preview and confirm', async () => {
    const {server, tools} = fakeServer()
    registerRollbackTool(server, {pathNoun: 'snippets directory', resource: 'snippet'})
    const snippetRollback = tools.get('snippet_rollback')!

    queued.push({data: {drift: undefined, status: 'dry-run'}, ok: true})
    const preview = await snippetRollback({env: 'staging'})
    expect(mockedRunLps).toHaveBeenNthCalledWith(2, ['snippet', 'rollback', '--env', 'staging', '--yes', '--dry-run'], {cwd: SNAP})
    const {confirmation} = JSON.parse(preview.content[0].text) as {confirmation: string}

    // Something else touched the environment between preview and confirm.
    queued.push({
      data: {drift: {added: [], changed: ['9'], removed: []}, status: 'dry-run'},
      ok: true,
    })
    const confirmed = await snippetRollback({confirmation, env: 'staging'})

    expect(confirmed.isError).toBe(true)
    expect(JSON.parse(confirmed.content[0].text)).toEqual({
      error: {message: expect.any(String), name: 'STALE_PREVIEW'},
      status: 'error',
    })
    // Two dry-runs only: the confirmed call never reached the real (non-dry-run) apply.
    expect(mockedRunLps).toHaveBeenCalledTimes(3)
    expect(mockedRunLps).toHaveBeenNthCalledWith(3, ['snippet', 'rollback', '--env', 'staging', '--yes', '--dry-run'], {cwd: SNAP})
  })
})
