import {readdirSync} from 'node:fs'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {beforeAll, beforeEach, describe, expect, it, vi} from 'vitest'
import {z} from 'zod'

// What each tool runs, for the smallest call an agent can make and for a call with every input
// filled. A flag sent unasked (`--force`, `--prune`, `--overwrite`), an input dropped on the way (the
// environment, a filter) or a call confirmed under another tool's name shows here. The commands and
// flags themselves are checked against the CLI by cli-parity.test.ts.

type Call = {confirmation?: string; line: string; timeoutMs?: number; tool?: string}
const calls = vi.hoisted(() => [] as Call[])
const run = vi.hoisted(() => async (args: string[], options?: {timeoutMs?: number}) => {
  calls.push({line: args.join(' '), timeoutMs: options?.timeoutMs})
  return {data: {}, ok: true}
})
vi.mock('../../src/lib/run-lps.js', () => ({runLps: run}))
vi.mock('../../src/lib/run-pull.js', () => ({runPull: run}))
vi.mock('../../src/lib/mutating-tool.js', () => ({
  runMutatingTool: async (tool: string, args: string[], confirmation?: string, options?: {timeoutMs?: number}) => {
    calls.push({confirmation, line: args.join(' '), timeoutMs: options?.timeoutMs, tool})
    return {status: 'dryRun'}
  },
}))

// tool: [smallest call, every input filled]. A text input is filled with its own name.
const EXPECTED: Record<string, [string, string]> = {
  acf_list: ['acf list', 'acf list --env env --type field-groups'],
  acf_pull: ['acf pull', 'acf pull path --env env --overwrite --type field-groups'],
  acf_push: ['acf push', 'acf push path --env env --overwrite --type field-groups'],
  acf_rollback: ['acf rollback --yes', 'acf rollback path --env env --overwrite --to to --yes'],
  app_list: ['app list', 'app list --env env'],
  app_pull: ['app pull', 'app pull path --env env --overwrite'],
  app_push: ['app push', 'app push name --env env --no-build'],
  app_rm: ['app rm name', 'app rm name --env env'],
  app_rollback: ['app rollback --yes', 'app rollback --env env --overwrite --to to --yes'],
  block_list: ['block list', 'block list --env env'],
  block_pull: ['block pull', 'block pull path --env env --overwrite'],
  block_push: ['block push', 'block push path --env env --overwrite'],
  block_rm: ['block rm slug --yes', 'block rm slug --env env --yes'],
  block_rollback: ['block rollback --yes', 'block rollback path --env env --overwrite --to to --yes'],
  composer_pull: ['composer pull', 'composer pull --env env --overwrite'],
  composer_push: ['composer push --yes', 'composer push --env env --force --yes'],
  composer_rollback: ['composer rollback --yes', 'composer rollback --env env --overwrite --force --to to --yes'],
  content_copy: ['content copy from --yes', 'content copy from --yes --skip-unsupported'],
  cpt_list: ['cpt list', 'cpt list --env env'],
  cpt_pull: ['cpt pull', 'cpt pull path --env env --overwrite'],
  cpt_push: ['cpt push', 'cpt push path --env env --overwrite'],
  cpt_rm: ['cpt rm slug --yes', 'cpt rm slug --env env --yes'],
  cpt_rollback: ['cpt rollback --yes', 'cpt rollback path --env env --overwrite --to to --yes'],
  diff: ['diff', 'diff --env env --skip-unsupported --only snippet --skip composer --against against'],
  doctor: ['doctor', 'doctor --env env'],
  measure: ['measure route', 'measure route --env env --count count'],
  form_list: ['form list', 'form list --env env'],
  form_pull: ['form pull', 'form pull path --env env --overwrite'],
  form_push: ['form push', 'form push path --env env --overwrite'],
  form_rollback: ['form rollback --yes', 'form rollback path --env env --overwrite --to to --yes'],
  hook_list: ['hook list', 'hook list --env env'],
  hook_pull: ['hook pull', 'hook pull path --env env --overwrite'],
  hook_push: ['hook push', 'hook push path --env env --overwrite --no-prune'],
  hook_rm: ['hook rm slug --yes', 'hook rm slug --env env --yes'],
  hook_rollback: ['hook rollback --yes', 'hook rollback path --env env --overwrite --to to --yes'],
  logs: ['logs', 'logs --env env --grep=grep --lines=lines --since=since --source=php'],
  menu_list: ['menu list', 'menu list --env env'],
  menu_pull: ['menu pull', 'menu pull path --env env --overwrite'],
  menu_push: ['menu push', 'menu push path --env env --overwrite'],
  menu_rollback: ['menu rollback --yes', 'menu rollback path --env env --overwrite --to to --yes'],
  meta_list: ['meta list', 'meta list --env env'],
  meta_pull: ['meta pull', 'meta pull path --env env --overwrite'],
  meta_push: ['meta push', 'meta push path --env env --overwrite'],
  meta_rm: ['meta rm slug --yes', 'meta rm slug --env env --yes'],
  meta_rollback: ['meta rollback --yes', 'meta rollback path --env env --overwrite --to to --yes'],
  option_add: ['option add name', 'option add name --env env'],
  option_list: ['option list', 'option list --env env --no-core --plugin plugin'],
  option_pull: ['option pull', 'option pull path --env env --overwrite'],
  option_push: ['option push', 'option push path --env env --overwrite'],
  option_rm: ['option rm name', 'option rm name --env env --local-only --path path'],
  option_rollback: ['option rollback --yes', 'option rollback path --env env --overwrite --to to --yes'],
  page_list: ['page list', 'page list --env env'],
  page_push: ['page push', 'page push slug --env env --overwrite'],
  page_rm: ['page rm slug --yes', 'page rm slug --env env --yes'],
  page_rollback: ['page rollback --yes', 'page rollback path --env env --overwrite --to to --yes'],
  pattern_list: ['pattern list', 'pattern list --env env'],
  pattern_pull: ['pattern pull', 'pattern pull path --env env --overwrite'],
  pattern_push: ['pattern push', 'pattern push path --env env --overwrite'],
  pattern_rm: ['pattern rm slug --yes', 'pattern rm slug --env env --yes'],
  pattern_rollback: ['pattern rollback --yes', 'pattern rollback path --env env --overwrite --to to --yes'],
  performance: ['performance', 'performance --env env --endpoint=endpoint --since=since'],
  plugin_add: ['plugin add slug', 'plugin add slug --version version'],
  plugin_audit: ['plugin audit', 'plugin audit'],
  plugin_outdated: ['plugin outdated', 'plugin outdated'],
  plugin_pull: ['plugin pull', 'plugin pull --env env --overwrite --plugin plugins'],
  plugin_push: ['plugin push --yes', 'plugin push --env env --force --prune --yes'],
  plugin_rollback: ['plugin rollback --yes', 'plugin rollback --env env --overwrite --force --to to --yes'],
  plugin_status: ['plugin status', 'plugin status --env env'],
  plugin_update: ['plugin update', 'plugin update slugs --minor'],
  pull: ['pull', 'pull --env env --overwrite --skip-unsupported'],
  push: ['push --yes', 'push --env env --overwrite --skip-unsupported --only plugin --skip snippet --yes'],
  role_list: ['role list', 'role list --env env'],
  role_pull: ['role pull', 'role pull path --env env --overwrite'],
  role_push: ['role push', 'role push path --env env --overwrite'],
  role_rm: ['role rm slug --yes', 'role rm slug --env env --yes'],
  role_rollback: ['role rollback --yes', 'role rollback path --env env --overwrite --to to --yes'],
  route_list: ['route list', 'route list --env env'],
  route_pull: ['route pull', 'route pull path --env env --overwrite'],
  route_push: ['route push', 'route push path --env env --overwrite --no-prune'],
  route_rm: ['route rm slug --yes', 'route rm slug --env env --yes'],
  route_rollback: ['route rollback --yes', 'route rollback path --env env --overwrite --to to --yes'],
  smoke: ['smoke', 'smoke --env env'],
  snippet_list: ['snippet list', 'snippet list --env env'],
  snippet_pull: ['snippet pull', 'snippet pull path --env env --overwrite'],
  snippet_push: ['snippet push --no-prune', 'snippet push path --env env --overwrite --prune'],
  snippet_rm: ['snippet rm slug --yes', 'snippet rm slug --env env --yes'],
  snippet_rollback: ['snippet rollback --yes', 'snippet rollback path --env env --overwrite --to to --yes'],
  status: ['status', 'status --env env'],
  taxonomy_list: ['taxonomy list', 'taxonomy list --env env'],
  taxonomy_pull: ['taxonomy pull', 'taxonomy pull path --env env --overwrite'],
  taxonomy_push: ['taxonomy push', 'taxonomy push path --env env --overwrite'],
  taxonomy_rm: ['taxonomy rm slug --yes', 'taxonomy rm slug --env env --yes'],
  taxonomy_rollback: ['taxonomy rollback --yes', 'taxonomy rollback path --env env --overwrite --to to --yes'],
  theme_activate: ['theme activate', 'theme activate stylesheet --env env'],
  theme_add: ['theme add slug', 'theme add slug --version version'],
  theme_child_list: ['theme child list', 'theme child list --env env'],
  theme_child_push: ['theme child push', 'theme child push --env env --overwrite'],
  theme_child_rollback: ['theme child rollback --yes', 'theme child rollback path --env env --overwrite --to to --yes'],
  theme_pull: ['theme pull', 'theme pull --env env --overwrite'],
  theme_push: ['theme push --yes', 'theme push --env env --force --yes'],
  theme_status: ['theme status', 'theme status --env env'],
  theme_style_pull: ['theme style pull', 'theme style pull path --env env --overwrite'],
  theme_style_push: ['theme style push', 'theme style push path --env env --overwrite'],
  theme_style_rollback: ['theme style rollback --yes', 'theme style rollback path --env env --overwrite --to to --yes'],
  theme_version_pull: ['theme version pull', 'theme version pull --env env --overwrite'],
  theme_version_push: ['theme version push --yes', 'theme version push --env env --force --yes'],
  theme_version_rollback: ['theme version rollback --yes', 'theme version rollback --env env --overwrite --force --to to --yes'],
  validate: ['validate', 'validate'],
}

// A Composer run or a run over every resource outlives the default timeout of a call.
const LONG_RUNS: Record<string, number> = {
  composer_push: 620_000,
  composer_rollback: 620_000,
  content_copy: 600_000,
  measure: 620_000,
  plugin_push: 620_000,
  plugin_rollback: 620_000,
  pull: 600_000,
  push: 600_000,
  theme_push: 620_000,
  theme_version_push: 620_000,
  theme_version_rollback: 620_000,
}

type Handler = (input: Record<string, unknown>) => Promise<unknown>
type JsonSchema = {enum?: string[]; items?: JsonSchema; type?: string}
const tools = new Map<string, {handler: Handler; shape: Record<string, z.ZodType>}>()

beforeAll(async () => {
  const server = {
    registerTool(name: string, definition: {inputSchema?: Record<string, z.ZodType>}, handler: Handler) {
      tools.set(name, {handler, shape: definition.inputSchema ?? {}})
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

beforeEach(() => {
  calls.length = 0
})

function fill(key: string, schema: JsonSchema): unknown {
  if (schema.type === 'array') return [fill(key, schema.items ?? {})]
  if (schema.type === 'boolean') return true
  // `only` and `skip` take the same names: two different ones, or a swap would not show.
  return (key === 'skip' ? schema.enum?.at(-1) : schema.enum?.[0]) ?? key
}

function inputs(shape: Record<string, z.ZodType>, all: boolean): Record<string, unknown> {
  const {properties = {}, required = []} = z.toJSONSchema(z.object(shape)) as {properties?: Record<string, JsonSchema>; required?: string[]}
  // `list` turns a rollback into a read, see resource-tools.test.ts.
  const keys = all ? Object.keys(properties).filter((key) => key !== 'list') : required
  return Object.fromEntries(keys.map((key) => [key, fill(key, properties[key])]))
}

async function callOf(name: string, all: boolean): Promise<Call> {
  const {handler, shape} = tools.get(name)!
  await handler(inputs(shape, all))
  expect(calls, name).toHaveLength(1)
  return calls.pop()!
}

describe('every tool', () => {
  it('runs exactly the command its inputs ask for', async () => {
    const actual: Record<string, [string, string]> = {}
    for (const name of tools.keys()) actual[name] = [(await callOf(name, false)).line, (await callOf(name, true)).line]

    expect(actual).toEqual(EXPECTED)
  })

  it('that changes the site passes its own name and the confirmation it was given', async () => {
    for (const [name, {shape}] of tools) {
      if (!('confirmation' in shape)) continue
      expect(await callOf(name, true)).toMatchObject({confirmation: 'confirmation', tool: name})
      expect((await callOf(name, false)).confirmation, name).toBeUndefined()
    }
  })

  it('has the default timeout, or a longer one for a run that needs it', async () => {
    const actual: Record<string, number> = {}
    for (const name of tools.keys()) {
      const {timeoutMs} = await callOf(name, false)
      if (timeoutMs !== undefined) actual[name] = timeoutMs
    }

    expect(actual).toEqual(LONG_RUNS)
  })
})
