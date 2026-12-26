import {readdirSync} from 'node:fs'
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest'
import {z} from 'zod'

// The safety rules every tool must follow, checked on all of them: a new tool is covered the day it
// is added. Only the CLI is faked, the handshake and the path checks are the real ones.

let environmentType = 'local'
const calls = vi.hoisted(() => [] as string[][])
vi.mock('../../src/lib/run-lps.js', () => ({
  runLps: async (args: string[]) => {
    calls.push(args)
    return {data: args[0] === 'status' ? {environment: 'site', environmentType} : {}, ok: true}
  },
}))

// Tools that are neither behind the confirmation handshake nor a pull: they change nothing on the
// site. A new tool fails the first test until it has the handshake, is a pull, or is added here.
const READS_THE_SITE = [
  'acf_list', 'app_list', 'block_list', 'cpt_list', 'diff', 'doctor', 'form_list', 'hook_list', 'logs', 'measure', 'menu_list', 'meta_list', 'option_list',
  'page_list', 'pattern_list', 'performance', 'plugin_audit', 'plugin_outdated', 'plugin_status', 'role_list', 'route_list', 'smoke', 'snippet_list',
  'status', 'taxonomy_list', 'theme_child_list', 'theme_status', 'validate',
]
const WRITES_PROJECT_FILES_ONLY = ['option_add', 'plugin_add', 'plugin_update', 'theme_add']

type Tool = {handler: (input: Record<string, unknown>) => Promise<{isError?: boolean}>; name: string; shape: Record<string, z.ZodType>}
const tools: Tool[] = []

beforeAll(async () => {
  const server = {
    registerTool(name: string, definition: {inputSchema?: Tool['shape']}, handler: Tool['handler']) {
      tools.push({handler, name, shape: definition.inputSchema ?? {}})
    },
  }
  const dir = fileURLToPath(new URL('../../src/tools/', import.meta.url))
  for (const file of readdirSync(dir)) {
    const module = (await import(/* @vite-ignore */ pathToFileURL(dir + file).href)) as Record<string, unknown>
    for (const [name, register] of Object.entries(module)) {
      if (name.startsWith('register') && typeof register === 'function') (register as (s: unknown) => void)(server)
    }
  }
})

let base: string
let previousCwd: string

beforeEach(async () => {
  calls.length = 0
  environmentType = 'local'
  previousCwd = process.cwd()
  base = await realpath(await mkdtemp(join(tmpdir(), 'every-tool-')))
  await mkdir(join(base, 'project'))
  process.chdir(join(base, 'project'))
})

afterEach(async () => {
  process.chdir(previousCwd)
  await rm(base, {force: true, recursive: true})
})

const isMutating = (tool: Tool) => 'confirmation' in tool.shape
const isPull = (tool: Tool) => /(?:^|_)pull$/.test(tool.name)
const isStatus = (args: string[]) => args[0] === 'status'

// Only what the tool requires: a plain call, as an agent would make it.
function requiredInput(tool: Tool): Record<string, unknown> {
  const required = Object.entries(tool.shape).filter(([, schema]) => !schema.safeParse(undefined).success)
  return z.object(tool.shape).parse(Object.fromEntries(required.map(([key]) => [key, 'x'])))
}

// Runs every tool of a kind and returns the names of those that break the rule.
async function offenders(kind: (tool: Tool) => boolean, input: Record<string, unknown>, isSafe: (isError: boolean) => boolean): Promise<string[]> {
  const found: string[] = []
  const selected = tools.filter((tool) => kind(tool))
  expect(selected.length).toBeGreaterThan(10)
  for (const tool of selected) {
    calls.length = 0
    const {isError} = await tool.handler({...requiredInput(tool), ...input})
    if (!isSafe(isError === true)) found.push(tool.name)
  }

  return found
}

// Each rule runs dozens of tools, most of them with a real copy of the project.
describe('every tool', {timeout: 60_000}, () => {
  it('has the confirmation handshake, is a pull, or is known to change nothing on the site', () => {
    const others = tools.filter((tool) => !isMutating(tool) && !isPull(tool)).map(({name}) => name)
    expect(new Set(others)).toEqual(new Set([...READS_THE_SITE, ...WRITES_PROJECT_FILES_ONLY]))
  })

  it('that changes the site only runs a dry run without a confirmation', async () => {
    const isSafe = () => calls.some((args) => args.includes('--dry-run')) && calls.every((args) => isStatus(args) || args.includes('--dry-run'))
    expect(await offenders(isMutating, {}, isSafe)).toEqual([])
  })

  it('that changes the site refuses a forged confirmation before running anything', async () => {
    expect(await offenders(isMutating, {confirmation: 'forged'}, (isError) => isError && calls.length === 0)).toEqual([])
  })

  it.each([{}, {env: 'site'}])('that changes the site refuses production (%o)', async (input) => {
    environmentType = 'production'
    expect(await offenders(isMutating, input, (isError) => isError && calls.every((args) => isStatus(args)))).toEqual([])
  })

  it('that pulls or changes the site refuses a project mapped outside the working directory', async () => {
    await writeFile('loopress.json', JSON.stringify({rootDir: '..'}))
    const refused = (isError: boolean) => isError && calls.every((args) => isStatus(args))
    expect(await offenders(isPull, {}, refused)).toEqual([])
    expect(await offenders(isMutating, {}, refused)).toEqual([])
  })
})
