import {beforeEach, describe, expect, it, vi} from 'vitest'

const runMutatingTool = vi.hoisted(() => vi.fn().mockResolvedValue({status: 'dryRun'}))
const runLps = vi.hoisted(() => vi.fn().mockResolvedValue({data: {}, ok: true}))
vi.mock('../../src/lib/mutating-tool.js', () => ({runMutatingTool}))
vi.mock('../../src/lib/run-lps.js', () => ({runLps}))
vi.mock('../../src/lib/tool-result.js', () => ({toCallToolResult: (x: unknown) => x, unwrap: (x: unknown) => x}))

const {registerResourceTools, registerRollbackTool} = await import('../../src/lib/resource-tools.js')

type Handler = (input: Record<string, unknown>) => Promise<unknown>

function fakeServer() {
  const tools = new Map<string, Handler>()
  const server = {
    registerTool(name: string, _def: unknown, handler: Handler) {
      tools.set(name, handler)
    },
  }
  return {server: server as never, tools}
}

function register(overrides: Record<string, unknown> = {}) {
  const {server, tools} = fakeServer()
  registerResourceTools(server, {
    descriptions: {list: 'l', pull: 'p', push: 'push', rm: 'rm'},
    pathNoun: 'route directory',
    resource: 'route',
    ...overrides,
  })
  return tools
}

describe('registerResourceTools', () => {
  beforeEach(() => {
    runMutatingTool.mockClear()
    runLps.mockClear()
  })

  it('registers rm and a prune-capable push only when opted in', () => {
    expect([...register({supportsPrune: true, supportsRm: true}).keys()].sort((a, b) => a.localeCompare(b))).toEqual([
      'route_list',
      'route_pull',
      'route_push',
      'route_rm',
    ])
    expect([...register().keys()].sort((a, b) => a.localeCompare(b))).toEqual(['route_list', 'route_pull', 'route_push'])
  })

  it('route_rm runs `route rm <file> --yes` through the confirm handshake', async () => {
    const tools = register({supportsRm: true})
    await tools.get('route_rm')!({env: 'prod', slug: 'hello'})

    expect(runMutatingTool).toHaveBeenCalledWith('route_rm', ['route', 'rm', 'hello', '--env', 'prod', '--yes'], undefined)
  })

  it('route_rm rejects a slug starting with "-" at the schema layer', () => {
    // The schema refine is on the tool definition; assert the shape rather than dispatching.
    const {server} = fakeServer()
    const defs: {name: string; def: {inputSchema: {slug?: {safeParse(v: unknown): {success: boolean}}}}}[] = []
    ;(server as {registerTool: unknown}).registerTool = (name: string, def: unknown) => {
      defs.push({def: def as never, name})
    }
    registerResourceTools(server as never, {
      descriptions: {list: 'l', pull: 'p', push: 'push', rm: 'rm'},
      pathNoun: 'route directory',
      resource: 'route',
      supportsRm: true,
    })
    const rmDef = defs.find((d) => d.name === 'route_rm')!
    expect(rmDef.def.inputSchema.slug!.safeParse('--yes').success).toBe(false)
    expect(rmDef.def.inputSchema.slug!.safeParse('hello').success).toBe(true)
  })

  it('route_push appends --no-prune only when noPrune is true', async () => {
    const tools = register({supportsPrune: true})

    await tools.get('route_push')!({noPrune: true})
    expect(runMutatingTool).toHaveBeenLastCalledWith('route_push', ['route', 'push', '--no-prune'], undefined)

    await tools.get('route_push')!({noPrune: false})
    expect(runMutatingTool).toHaveBeenLastCalledWith('route_push', ['route', 'push'], undefined)
  })

  it('route_push without noPrune leaves the CLI default (prune, guarded by the CLI) and forwards env, path and overwrite', async () => {
    const tools = register({supportsPrune: true})

    await tools.get('route_push')!({})
    expect(runMutatingTool).toHaveBeenLastCalledWith('route_push', ['route', 'push'], undefined)

<<<<<<< Updated upstream
    await tools.get('route_push')!({confirmation: 'tok', env: 'staging', noPrune: true, overwrite: true, path: 'routes'})
=======
    await tools.get('route_push')!({confirmToken: 'tok', env: 'staging', noPrune: true, overwrite: true, path: 'routes'})
>>>>>>> Stashed changes
    const args = runMutatingTool.mock.calls.at(-1)![1] as string[]
    expect(args.slice(0, 2)).toEqual(['route', 'push'])
    expect(args).toEqual(expect.arrayContaining(['--env', 'staging', '--overwrite', 'routes', '--no-prune']))
    expect(args).not.toContain('--yes')
  })

  it('snippet_push is additive: sends --prune when prune is true, --no-prune otherwise, and has no noPrune input', async () => {
    const tools = register({pruneOptIn: true, resource: 'snippet', supportsPrune: true})

    await tools.get('snippet_push')!({prune: true})
    expect(runMutatingTool).toHaveBeenLastCalledWith('snippet_push', ['snippet', 'push', '--prune'], undefined)

    await tools.get('snippet_push')!({})
    expect(runMutatingTool).toHaveBeenLastCalledWith('snippet_push', ['snippet', 'push', '--no-prune'], undefined)
  })

  it('registers route_rollback only when opted in', () => {
    expect([...register().keys()]).not.toContain('route_rollback')
    expect([...register({supportsRollback: true}).keys()]).toContain('route_rollback')
  })

  it('route_rollback with list runs `route rollback --list` as a plain read, bypassing the confirm handshake', async () => {
    const tools = register({supportsRollback: true})

    await tools.get('route_rollback')!({env: 'prod', list: true})

    expect(runLps).toHaveBeenCalledWith(['route', 'rollback', '--env', 'prod', '--list'])
    expect(runMutatingTool).not.toHaveBeenCalled()
  })

  it('route_rollback without list runs `route rollback --to <id> --yes` through the confirm handshake', async () => {
    const tools = register({supportsRollback: true})

<<<<<<< Updated upstream
    await tools.get('route_rollback')!({confirmation: 'tok', to: '123'})
=======
    await tools.get('route_rollback')!({confirmToken: 'tok', to: '123'})
>>>>>>> Stashed changes

    expect(runMutatingTool).toHaveBeenCalledWith('route_rollback', ['route', 'rollback', '--to', '123', '--yes'], 'tok')
  })
})

describe('registerRollbackTool', () => {
  beforeEach(() => {
    runMutatingTool.mockClear()
    runLps.mockClear()
  })

  it('uses toolName for the registered tool name, resource for the CLI topic', async () => {
    const {registerRollbackTool} = await import('../../src/lib/resource-tools.js')
    const {server, tools} = fakeServer()

    registerRollbackTool(server, {pathNoun: 'theme styles directory', resource: 'theme style', toolName: 'theme_style'})

    expect([...tools.keys()]).toEqual(['theme_style_rollback'])
    await tools.get('theme_style_rollback')!({})
    expect(runMutatingTool).toHaveBeenCalledWith('theme_style_rollback', ['theme', 'style', 'rollback', '--yes'], undefined)
  })
})

describe('registerRollbackTool', () => {
  beforeEach(() => {
    runMutatingTool.mockClear()
  })

  it('forwards force and the Composer timeout, with no path, for a lockfile rollback', async () => {
    const {server, tools} = fakeServer()
    registerRollbackTool(server, {force: true, resource: 'theme version', timeoutMs: 620_000, toolName: 'theme_version'})

    await tools.get('theme_version_rollback')!({env: 'prod', force: true})

    expect(runMutatingTool).toHaveBeenCalledWith(
      'theme_version_rollback',
      ['theme', 'version', 'rollback', '--env', 'prod', '--force', '--yes'],
      undefined,
      {timeoutMs: 620_000},
    )
  })
})
