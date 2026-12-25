import {readdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {beforeAll, describe, expect, it, vi} from 'vitest'
import {z} from 'zod'

// Parity between the tools and the CLI they wrap. Level 1: every command and flag a tool passes
// exists in the CLI. Level 2: every CLI command is reached by a tool or explicitly not exposed.
// The CLI's commands are loaded from the workspace's sources (never a committed manifest).

const calls = vi.hoisted(() => [] as {args: string[]; tool: string}[])
vi.mock('../src/lib/mutating-tool.js', () => ({
  runMutatingTool: vi.fn(async (tool: string, args: string[]) => {
    calls.push({args: [...args], tool})
    return {status: 'dryRun'}
  }),
}))
vi.mock('../src/lib/run-lps.js', () => ({
  runLps: vi.fn(async (args: string[]) => {
    calls.push({args: [...args], tool: '(runLps)'})
    return {data: {}, ok: true}
  }),
}))

// Commands the CLI has and the MCP deliberately does not expose, each with its reason. A new CLI
// command fails the coverage test until it is either given a tool or listed here.
const COVERED_BY_DIFF = 'covered by the single `diff` tool and its `only` list'
const NOT_EXPOSED: Record<string, string> = {
  ...Object.fromEntries(
    [
      'acf', 'block', 'cpt', 'form', 'hook', 'menu', 'meta', 'option', 'page', 'pattern', 'role', 'route', 'snippet', 'taxonomy',
      'theme:child', 'theme:style',
    ].map((topic) => [`${topic}:diff`, COVERED_BY_DIFF]),
  ),
  'composer:init': 'scaffolds composer.json in the project, a one-time local setup done by a human',
  dev: 'long-running watch process, not a request/response tool call',
  eject: 'interactive and destructive: removes Loopress from a project, a human decision',
  help: 'oclif built-in, not a Loopress feature',
  init: 'interactive project setup, run by a human in a terminal',
  login: 'interactive account login, no account is needed for the MCP',
  logout: 'interactive account logout',
  'project:config': 'edits the machine config (interactive)',
  'project:export': 'machine config management, not a site operation',
  'project:link': 'machine config management, not a site operation',
  'project:list': 'machine config management, not a site operation',
  'project:rm': 'machine config management, not a site operation',
  'project:rotate': 'rotates credentials, a human decision',
  'project:switch': 'machine config management, not a site operation',
  'telemetry:disable': 'user consent setting, never changed by an agent',
  'telemetry:enable': 'user consent setting, never changed by an agent',
}

type CliCommand = {
  aliases?: string[]
  args: Record<string, unknown>
  flags: Record<string, {allowNo?: boolean; description?: string; type: string}>
  hidden?: boolean
  hiddenAliases?: string[]
  id: string
}

const CLI_ROOT = fileURLToPath(new URL('../../cli', import.meta.url))

let commands = new Map<string, CliCommand>()
// alias id -> the command id it stands for (`scf:diff` -> `acf:diff`).
const primaryOf = new Map<string, string>()
const captured: {args: string[]; tool: string}[] = []
const shapes = new Map<string, Record<string, z.ZodType>>()

type Handler = (input: Record<string, unknown>) => Promise<unknown>

function sample(schema: Record<string, unknown>): unknown {
  const options = (schema.enum ?? (schema.anyOf as Record<string, unknown>[] | undefined)?.map((s) => s.const)) as unknown[] | undefined
  if (options) return options.find((v) => v !== undefined)
  switch (schema.type) {
    case 'array': {
      return [sample((schema.items ?? {}) as Record<string, unknown>)]
    }

    case 'boolean': {
      return true
    }

    case 'integer':
    case 'number': {
      return 1
    }

    case 'object': {
      return {}
    }

    default: {
      return 'x'
    }
  }
}

// An input with every field filled, from the tool's own zod shape.
function fullInput(shape: Record<string, z.ZodType>): Record<string, unknown> {
  const json = z.toJSONSchema(z.object(shape)) as {properties?: Record<string, Record<string, unknown>>}
  return Object.fromEntries(Object.entries(json.properties ?? {}).map(([key, schema]) => [key, sample(schema)]))
}

beforeAll(async () => {
  const cliRequire = createRequire(`${CLI_ROOT}/package.json`)
  const {Config} = (await import(pathToFileURL(cliRequire.resolve('@oclif/core')).href)) as {
    Config: {load(options: {devPlugins: boolean; root: string}): Promise<{commands: CliCommand[]}>}
  }
  const config = await Config.load({devPlugins: false, root: CLI_ROOT})
  commands = new Map(config.commands.map((command) => [command.id, command]))
  for (const command of config.commands) {
    for (const alias of [...(command.aliases ?? []), ...(command.hiddenAliases ?? [])]) {
      if (alias !== command.id) primaryOf.set(alias, command.id)
    }
  }

  const tools = new Map<string, {handler: Handler; shape: Record<string, z.ZodType>}>()
  const server = {
    registerTool(name: string, def: {inputSchema?: Record<string, z.ZodType>}, handler: Handler) {
      tools.set(name, {handler, shape: def.inputSchema ?? {}})
    },
  }

  const dir = fileURLToPath(new URL('../src/tools/', import.meta.url))
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const module = (await import(/* @vite-ignore */ pathToFileURL(dir + file).href)) as Record<string, unknown>
    for (const [name, register] of Object.entries(module)) {
      if (name.startsWith('register') && typeof register === 'function') (register as (s: unknown) => void)(server)
    }
  }

  for (const [tool, {handler, shape}] of tools) {
    shapes.set(tool, shape)
    const before = calls.length
    await handler(fullInput(shape))
    captured.push(...calls.splice(before).map((call) => ({args: call.args, tool})))
  }
}, 120_000)

// `['acf', 'push', 'dir', '--env', 'x']` -> command `acf:push` and what follows it.
function resolve(args: string[]): {command?: CliCommand; rest: string[]} {
  for (let n = Math.min(args.length, 4); n > 0; n--) {
    const command = commands.get(args.slice(0, n).join(':'))
    if (command) return {command, rest: args.slice(n)}
  }

  return {rest: args}
}

// What a call passes that its command does not accept.
function problemsOf(tool: string, args: string[]): string[] {
  const {command, rest} = resolve(args)
  if (!command) return [`${tool}: no CLI command in "${args.join(' ')}"`]

  const problems: string[] = []
  let positionals = 0
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (!token.startsWith('--')) {
      positionals++
      continue
    }

    const name = token.slice(2).split('=')[0]
    const negated = name.startsWith('no-') ? command.flags[name.slice(3)] : undefined
    const flag = (command.flags[name] as CliCommand['flags'][string] | undefined) ?? (negated?.allowNo ? negated : undefined)
    if (!flag) problems.push(`${tool}: "${command.id}" has no --${name} flag`)
    else if (flag.type === 'option' && !token.includes('=')) i++
  }

  const max = Object.keys(command.args).length
  if (positionals > max) problems.push(`${tool}: "${command.id}" takes ${max} positional(s), got ${positionals}`)
  return problems
}

describe('MCP tools against the CLI', () => {
  it('registers tools and loads the CLI commands', () => {
    expect(commands.size).toBeGreaterThan(50)
    expect(captured.length).toBeGreaterThan(50)
  })

  it('passes only commands, flags and positionals the CLI has', () => {
    const problems = captured.flatMap(({args, tool}) => problemsOf(tool, args))
    expect(problems).toEqual([])
  })

  // The CLI lists the names after the colon of the flag's description (selectionFlags).
  it.each(['push', 'diff'])('%s names the same resources as the CLI in only and skip', (tool) => {
    const listed = commands.get(tool)?.flags.only.description?.split(': ')[1].split(', ') ?? []
    expect(listed.length).toBeGreaterThan(10)

    const {properties = {}} = z.toJSONSchema(z.object(shapes.get(tool))) as {properties?: Record<string, {items: {enum: string[]}}>}
    for (const input of ['only', 'skip']) expect(new Set(properties[input].items.enum)).toEqual(new Set(listed))
  })

  it('exposes every CLI command, or lists it in NOT_EXPOSED with a reason', () => {
    const aliasIds = new Set(primaryOf.keys())
    const reached = new Set(
      captured.flatMap(({args}) => {
        const id = resolve(args).command?.id
        return id ? [primaryOf.get(id) ?? id] : []
      }),
    )
    const all = [...commands.values()].filter((c) => !c.hidden && !aliasIds.has(c.id)).map((c) => c.id)

    const missing = all.filter((id) => !reached.has(id) && !(id in NOT_EXPOSED))
    expect(missing, 'CLI commands with no MCP tool: add a tool, or list them in NOT_EXPOSED with a reason').toEqual([])

    const stale = Object.keys(NOT_EXPOSED).filter((id) => !all.includes(id) || reached.has(id))
    expect(stale, 'NOT_EXPOSED entries that no longer exist or are now exposed: remove them').toEqual([])
  })
})
