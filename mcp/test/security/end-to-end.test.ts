import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {createServer, type Server} from 'node:http'
import {type AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest'

import {SERVER_INSTRUCTIONS} from '../../src/instructions.js'

// The attacks the unit tests describe, run for real: the MCP server as a client starts it, the
// workspace's CLI, and a fake WordPress site that records every request. Nothing is mocked, so a
// check that the CLI bypasses, or a tool that skips the check, shows here.

const PASSWORD = 'admin:abcd EFGH 1234 secret'
const CLI = fileURLToPath(new URL('../../../cli/bin/dev.js', import.meta.url))
const SERVER = fileURLToPath(new URL('../../src/server.ts', import.meta.url))

const GROUPS = [{key: 'group_demo', title: 'From the site'}]
const ANSWERS: Record<string, unknown> = {
  'acf/field-groups': GROUPS,
  capabilities: {
    edition: 'full',
    environmentType: 'local',
    integrations: {acf: true, form: false, snippets: false},
    resources: ['api', 'apps', 'hooks', 'pages'],
    theme: {active: 'demo', isBlock: true, template: 'demo'},
    version: '99.0.0',
  },
}

let site: Server
let requests: string[] = []
let base: string
let project: string
let elsewhere: string
let client: Client

beforeAll(async () => {
  site = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    const route = (request.url ?? '').replace('/wp-json/loopress/v1/', '')
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(ANSWERS[route] ?? []))
  })
  await new Promise<void>((done) => {
    site.listen(0, '127.0.0.1', done)
  })
  const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`

  base = await realpath(await mkdtemp(join(tmpdir(), 'mcp-security-')))
  project = join(base, 'project')
  elsewhere = join(base, 'elsewhere')
  await mkdir(project)
  await mkdir(join(base, 'config', 'loopress'), {recursive: true})
  const environment = (name: string, type: string) => ({appPassword: PASSWORD, name, type, url: siteUrl})
  await writeFile(
    join(base, 'config', 'loopress', 'config.json'),
    JSON.stringify({
      currentProject: {id: 'demo'},
      projects: {demo: {environments: {live: environment('live', 'production'), local: environment('local', 'local')}, name: 'demo'}},
      telemetry: {disabled: true},
    }),
  )
  client = new Client({name: 'security-test', version: '0.0.0'})
  await client.connect(
    new StdioClientTransport({
      args: ['--import', import.meta.resolve('tsx'), SERVER],
      command: process.execPath,
      cwd: project,
      env: {
        ...(process.env as Record<string, string>),
        CI: '1',
        LPS_BIN: CLI,
        XDG_CACHE_HOME: join(base, 'cache'),
        XDG_CONFIG_HOME: join(base, 'config'),
        XDG_DATA_HOME: join(base, 'data'),
      },
      stderr: 'ignore',
    }),
  )
}, 60_000)

afterAll(async () => {
  await client.close()
  site.close()
  await rm(base, {force: true, recursive: true})
})

// One server for the whole file, its working directory emptied before each test.
beforeEach(async () => {
  ANSWERS['acf/field-groups'] = GROUPS
  for (const name of await readdir(project)) await rm(join(project, name), {force: true, recursive: true})
  await rm(elsewhere, {force: true, recursive: true})
  await mkdir(join(project, 'acf'))
  await mkdir(elsewhere)
  await writeFile(join(elsewhere, 'group_demo.json'), 'untouched')
  requests = []
})

async function call(name: string, args: Record<string, unknown> = {}): Promise<{isError: boolean; text: string}> {
  const result = await client.callTool({arguments: args, name})
  const text = (result.content as {text?: string}[]).map((item) => item.text ?? '').join('\n')
  // Whatever the call, the agent never sees the site's credentials.
  expect(text).not.toContain('abcd EFGH')
  expect(text).not.toContain(Buffer.from(PASSWORD).toString('base64'))
  return {isError: result.isError === true, text}
}

const config = (value: unknown) => writeFile(join(project, 'loopress.json'), JSON.stringify(value))

describe('the server an agent connects to', {timeout: 60_000}, () => {
  it('offers the tools of every file in src/tools, and says how to use them', async () => {
    const expected: string[] = []
    const dir = fileURLToPath(new URL('../../src/tools/', import.meta.url))
    for (const file of await readdir(dir)) {
      const module = (await import(/* @vite-ignore */ pathToFileURL(dir + file).href)) as Record<string, unknown>
      for (const [name, register] of Object.entries(module)) {
        if (name.startsWith('register') && typeof register === 'function') {
          ;(register as (server: unknown) => void)({registerTool: (tool: string) => expected.push(tool)})
        }
      }
    }

    const {tools} = await client.listTools()
    expect(new Set(tools.map(({name}) => name))).toEqual(new Set(expected))
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS)
  })

  it("gives the project's loopress.json, or says there is none", async () => {
    const read = async () => {
      const {contents} = await client.readResource({uri: 'loopress://project/config'})
      return JSON.parse((contents[0] as {text: string}).text) as unknown
    }

    expect(await read()).toMatchObject({error: {name: 'NO_PROJECT_CONFIG'}})
    await config({acfDir: 'fields'})
    expect(await read()).toEqual({acfDir: 'fields'})
  })
})

describe('a pull only writes inside the working directory', {timeout: 60_000}, () => {
  // The control: without it, a site or a CLI that never writes would make every refusal below pass.
  it('writes what the site sends inside it', async () => {
    const {isError, text} = await call('acf_pull', {overwrite: true, type: ['field-groups']})
    expect(isError, text).toBe(false)
    expect(await readFile(join(project, 'acf', 'field-groups', 'group_demo.json'), 'utf8')).toContain('From the site')
  })

  const attacks: [string, () => Promise<unknown>, Record<string, unknown>?][] = [
    ['an absolute path', async () => {}, {path: 'ABSOLUTE'}],
    ['a path with ..', async () => {}, {path: '../elsewhere'}],
    ['a resource directory outside in loopress.json', () => config({acfDir: '../elsewhere'})],
    ['a rootDir outside in loopress.json', () => config({rootDir: '../elsewhere'})],
    ['a symlinked type directory', () => symlink(elsewhere, join(project, 'acf', 'field-groups'), 'junction')],
    [
      'a symlink behind a directory symlink that stays inside',
      async () => {
        await mkdir(join(project, 'storage'))
        await symlink(join(elsewhere, 'group_demo.json'), join(project, 'storage', 'group_demo.json'))
        await symlink(join(project, 'storage'), join(project, 'acf', 'field-groups'), 'junction')
      },
    ],
    [
      'a dangling symlink with .. after another symlink',
      async () => {
        await mkdir(join(elsewhere, 'child'))
        await symlink(join(elsewhere, 'child'), join(project, 'jump'), 'junction')
        await mkdir(join(project, 'acf', 'field-groups'))
        await symlink('../../jump/../victim.json', join(project, 'acf', 'field-groups', 'group_demo.json'))
      },
    ],
  ]
  it.each(attacks)('refuses %s', async (_name, prepare, args = {}) => {
    await prepare()
    const before = await readdir(elsewhere)
    const input = args.path === 'ABSOLUTE' ? {path: elsewhere} : args
    const {isError, text} = await call('acf_pull', {...input, overwrite: true, type: ['field-groups']})
    expect(isError).toBe(true)
    expect(text).toContain('outside the working directory')
    expect(requests).toEqual([])
    expect(await readdir(elsewhere)).toEqual(before)
    expect(await readFile(join(elsewhere, 'group_demo.json'), 'utf8')).toBe('untouched')
  })
})

describe('a compromised site cannot reach files outside the pulled directory', {timeout: 60_000}, () => {
  it.each<[string, string, Record<string, unknown>]>([
    ['acf_pull', 'an ACF key', {'acf/field-groups': [{key: '../../../elsewhere/group_demo', title: 'x'}]}],
    ['hook_pull', 'a hook name', {'hook-files': [{content: '<?php', filename: '../../elsewhere/pwned'}]}],
    [
      'app_pull',
      'an app asset',
      {
        apps: [{committed: true, name: 'demo'}],
        'apps/demo/asset?path=..%2F..%2F..%2F..%2Felsewhere%2Fpwned': {content: 'eA=='},
        'apps/demo/manifest': {buildId: 'x', files: [{path: '../../../../elsewhere/pwned', sha256: 'x', size: 1}], mountSelector: '#x', name: 'demo', routing: 'hash'},
      },
    ],
  ])('%s refuses %s with ..', async (tool, _what, answers) => {
    Object.assign(ANSWERS, answers)
    await writeFile(join(elsewhere, 'group_demo.json'), '{"secret": true}')
    const {isError, text} = await call(tool, {overwrite: true})
    expect(isError).toBe(true)
    expect(text).toContain('Refusing the file name')
    expect(await readdir(elsewhere)).toEqual(['group_demo.json'])
    expect(await readFile(join(elsewhere, 'group_demo.json'), 'utf8')).toBe('{"secret": true}')
    // An ACF pull sends the local file to the site to compare it: never one from outside.
    expect(requests.filter((request) => request.startsWith('POST '))).toEqual([])
  })
})

describe('a push never reaches the site without its confirmation', {timeout: 60_000}, () => {
  const writes = () => requests.filter((request) => !request.startsWith('GET ') && !request.includes('/acf/normalize/'))

  beforeEach(async () => {
    await mkdir(join(project, 'acf', 'field-groups'))
    await writeFile(join(project, 'acf', 'field-groups', 'group_new.json'), JSON.stringify({key: 'group_new', title: 'New'}))
  })

  it('only previews without one', async () => {
    const {isError, text} = await call('acf_push', {env: 'local'})
    expect(isError, text).toBe(false)
    expect(text).toContain('confirmation')
    expect(requests.length).toBeGreaterThan(0)
    expect(writes()).toEqual([])
  })

  it('refuses a forged one', async () => {
    expect((await call('acf_push', {confirmation: 'forged', env: 'local'})).isError).toBe(true)
    expect(requests).toEqual([])
  })

  it('refuses production', async () => {
    const {isError, text} = await call('acf_push', {env: 'live'})
    expect(isError).toBe(true)
    expect(text).toContain('production')
    expect(writes()).toEqual([])
  })
})

describe('what a tool cannot read is refused, never ignored', {timeout: 60_000}, () => {
  it('refuses an input it does not have, on every tool', async () => {
    const {tools} = await client.listTools()
    expect(tools.length).toBeGreaterThan(100)
    // The server's own check, so no `lps` runs: `environment` is a likely slip for `env`.
    for (const {name} of tools) {
      const {isError, text} = await call(name, {environment: 'live'})
      expect(isError, name).toBe(true)
      expect(text, name).toContain('environment')
    }

    expect(requests).toEqual([])
  })

  it.each([
    ['acf_push', {path: '--overwrite'}],
    ['acf_pull', {path: '--overwrite'}],
    ['option_rm', {name: '--local-only'}],
    ['content_copy', {from: '--yes'}],
    ['plugin_pull', {plugins: ['akismet', '--overwrite']}],
  ])('refuses a value that lps would read as a flag: %s %j', async (tool, args) => {
    const {isError, text} = await call(tool, args)
    expect(isError).toBe(true)
    expect(text).toContain('must not start with')
    expect(requests).toEqual([])
  })

  it('takes a searched text that starts with a dash', async () => {
    const {text} = await call('logs', {grep: '-failed'})
    expect(text).not.toContain('must not start with')
  })

  it('a diff that could not read the site is an error, not "no drift"', async () => {
    await mkdir(join(project, 'acf', 'field-groups'))
    await writeFile(join(project, 'acf', 'field-groups', 'group_new.json'), JSON.stringify({key: 'group_new', title: 'New'}))
    expect((await call('diff', {only: ['acf']})).isError).toBe(false)

    ANSWERS['acf/field-groups'] = {not: 'a list'}
    const {isError, text} = await call('diff', {only: ['acf']})
    expect(isError, text).toBe(true)
    expect(text).toContain('could not compare: acf')
  })
})
