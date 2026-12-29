import {ux} from '@oclif/core'
import got from 'got'
import {Buffer} from 'node:buffer'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeLastSeen} from '../../src/adapters/state/last-seen.js'
import Diff from '../../src/commands/diff.js'
import {authManager} from '../../src/config/auth.manager.js'
import {configManager} from '../../src/config/project-config.manager.js'
import {RESOURCE_IDS} from '../../src/core/resource-selection.js'
import {type EnvironmentConfig} from '../../src/types/config.js'
import {isRecord} from '../../src/utils/narrow.js'
import {makeCapabilities, makeLightCapabilities} from '../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

vi.mock('got', () => ({default: {post: vi.fn(async () => ({}))}}))

// The command resolves local files under localConfig.rootDir; tests point it at an absolute
// temp dir instead of process.chdir(), which Stryker's worker-thread pool disallows.
let dir: string

class TestDiff extends Diff {
  setup(siteConfig: EnvironmentConfig) {
    this.siteConfig = siteConfig
    this.projectId = 'id-acme'
    this.localConfig = {rootDir: dir}
  }
}

function missingComposerLock(): Error {
  return new Error('Not Found', {
    cause: {response: {body: JSON.stringify({error: 'composer.lock not found'}), statusCode: 404}},
  })
}

// The active theme every test's `wp/v2/themes` mock reports, never customized in the Site Editor
// (empty Global Styles), so the baseline has no local file and stays drift-free.
const ACTIVE_THEME = 'baseline-theme'

const ACTIVE_THEME_GLOBAL_STYLES_ID = 7

function themeEndpoints(path: string): unknown {
  if (path === 'wp/v2/themes') {
    return [
      {
        _links: {'wp:user-global-styles': [{href: `https://staging.acme.com/wp-json/wp/v2/global-styles/${ACTIVE_THEME_GLOBAL_STYLES_ID}`}]},
        status: 'active',
        stylesheet: ACTIVE_THEME,
        theme_supports: {'block-templates': true},
      },
    ]
  }

  if (path === `wp/v2/global-styles/${ACTIVE_THEME_GLOBAL_STYLES_ID}`) return {settings: {}, styles: {}}
  if (path === 'loopress/v1/child-theme') return {customized: [], parts: [], templates: []}
  return undefined
}

// Every list endpoint empty, settings an empty object, composer.json matching what the test
// writes to disk and no composer.lock: the baseline where nothing differs.
function baselineGet(composerJson = '{}') {
  return vi.fn(async (path: string) => {
    if (path === 'loopress/v1/menu-locations') return {}
    if (path === 'loopress/v1/composer/json') return {composerJson}
    if (path === 'loopress/v1/composer/lock') throw missingComposerLock()
    const themed = themeEndpoints(path)
    if (themed !== undefined) return themed
    return []
  })
}

function make(argv: string[], get: ReturnType<typeof vi.fn>, capabilities = makeCapabilities()) {
  const cmd = new TestDiff(argv, fakeOclifConfig)
  cmd.setup({...makeEnv('staging', 'https://staging.acme.com'), apiEnvironmentId: 'api-env-1'})
  const logs = silenceLogs(cmd)
  // ACF's normalize route, as a no-op: the files already hold what the site stores.
  const post = vi.fn(async (_path: string, body: {objects: unknown[]}) => body.objects)
  const answer = get as unknown as (path: string) => Promise<unknown>
  get = vi.fn(async (path: string) => {
    if (path === 'loopress/v1/capabilities') return capabilities
    const reply = await answer(path)
    // A site on the default namespace unless a test says otherwise.
    return path === 'loopress/v1/api-namespace' && !(isRecord(reply) && 'namespace' in reply) ? {namespace: 'loopress-api/v1'} : reply
  })
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, getAll: get, post}
  return {cmd, logs}
}

// A project that uses every resource (a directory with something in it), as `lps push` and
// `lps diff` only compare the resources the project uses.
function useEveryResource() {
  for (const name of ['acf', 'routes', 'blocks', 'cpt', 'forms', 'hooks', 'meta', 'options', 'pages', 'patterns', 'roles', 'snippets', 'taxonomies']) {
    mkdirSync(join(dir, name), {recursive: true})
    writeFileSync(join(dir, name, '.keep'), '')
  }
}

describe('diff', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dir = mkdtempSync(join(tmpdir(), 'lps-diff-cmd-'))
    writeFileSync(join(dir, 'composer.json'), '{}')
    // Menu locations always exist server-side; a clean baseline needs the local counterpart.
    mkdirSync(join(dir, 'menus'))
    writeFileSync(join(dir, 'menus', '.keep'), '')
    writeFileSync(join(dir, 'menus', 'menu-locations.json'), '{}')
    process.exitCode = 0
    delete process.env.LOOPRESS_TOKEN
    vi.spyOn(authManager, 'getAuth').mockReturnValue(null)
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
    process.exitCode = 0
  })

  it('reports its resources in the push order, RESOURCE_IDS', async () => {
    useEveryResource()
    const {cmd} = make([], baselineGet())

    const result = await cmd.run()

    const keys = Object.keys(result.resources)
    expect(keys.length).toBeGreaterThan(5)
    // `api-namespace` is the route's own setting, reported right after it.
    expect(keys.filter((key) => key !== 'api-namespace')).toEqual(RESOURCE_IDS.filter((id) => keys.includes(id)))
    expect(keys.indexOf('api-namespace')).toBe(keys.indexOf('route') + 1)
  })

  it('compares a resource whose last file was deleted, when the site still holds it', async () => {
    const baseline = baselineGet()
    const get = vi.fn(async (path: string) => (path === 'loopress/v1/post-types' ? [{args: {}, slug: 'film'}] : baseline(path)))
    const {cmd} = make([], get)

    const result = await cmd.run()

    expect(result.resources.cpt?.removed).toEqual(['film'])
    expect(result.resources.taxonomy?.status).toBe('skipped')
    expect(result.drift).toBe(true)
  })

  // Forms are on the site whoever made them: only the ones this machine pushed or pulled count.
  it.each([
    {drift: false, keys: [] as string[]},
    {drift: true, keys: ['4']},
  ])('compares deleted forms only when this machine saw them ($keys)', async ({drift, keys}) => {
    if (keys.length > 0) await writeLastSeen(dir, 'form', 'staging', {keys})
    const baseline = baselineGet()
    const get = vi.fn(async (path: string) => (path === 'loopress/v1/forms' ? [{id: 4, title: 'Contact'}, {id: 5, title: 'Never pulled'}] : baseline(path)))
    const {cmd} = make([], get)

    const result = await cmd.run()

    expect(result.drift).toBe(drift)
    expect(result.resources.form?.status === 'skipped').toBe(!drift)
    expect(result.resources.form?.removed).toEqual(keys)
  })

  it('reports no drift when every resource matches', async () => {
    const {cmd, logs} = make([], baselineGet())

    const result = await cmd.run()

    expect(result.drift).toBe(false)
    expect(result.left).toBe('staging')
    expect(result.right).toBe('local')
    expect(process.exitCode).not.toBe(1)
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('in sync'))
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('inconclusive'))
  })

  it('is inconclusive, never in sync, when a local file cannot be read', async () => {
    mkdirSync(join(dir, 'options'))
    writeFileSync(join(dir, 'options', 'blogname.json'), Buffer.from('{"name":"blogname","value":"café","autoload":"on"}', 'latin1'))
    const {cmd, logs} = make([], baselineGet())

    const result = await cmd.run()

    expect(result.resources.option?.error).toMatch(/^1 file could not be read: .*blogname\.json": not valid UTF-8/u)
    expect(process.exitCode).toBe(2)
    expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Everything is in sync'))
  })

  it('flags a local-only snippet as added and exits non-zero', async () => {
    mkdirSync(join(dir, 'snippets'))
    writeFileSync(join(dir, 'snippets', '.keep'), '')
    writeFileSync(join(dir, 'snippets', '9-x.php'), '<?php\n\nreturn 1;')
    writeFileSync(join(dir, 'snippets', '9-x.json'), JSON.stringify({active: true, id: 9, name: 'X', type: 'php'}))

    const {cmd} = make([], baselineGet())

    const result = await cmd.run()

    expect(result.drift).toBe(true)
    expect(result.resources.snippet?.added).toEqual(['9'])
    expect(process.exitCode).toBe(1)
  })

  it('reports a namespace drift between the site and loopress.json defaults', async () => {
    useEveryResource()
    const baseline = baselineGet()
    const get = vi.fn(async (path: string) => (path === 'loopress/v1/api-namespace' ? {namespace: 'old-api/v1'} : baseline(path)))
    const {cmd} = make([], get)

    const result = await cmd.run()

    expect(result.drift).toBe(true)
    expect(result.resources['api-namespace']?.changed.map((change) => change.id)).toEqual(['namespace'])
    expect(process.exitCode).toBe(1)
  })

  it('prints a tally line and renders the added item in its section', async () => {
    mkdirSync(join(dir, 'snippets'))
    writeFileSync(join(dir, 'snippets', '.keep'), '')
    writeFileSync(join(dir, 'snippets', '9-x.php'), '<?php\n\nreturn 1;')
    writeFileSync(join(dir, 'snippets', '9-x.json'), JSON.stringify({active: true, id: 9, name: 'X', type: 'php'}))

    const {cmd, logs} = make([], baselineGet())
    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('compared: 0 changed, 1 added, 0 removed'))
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('+ 9'))
  })

  it('tallies changed and removed counts accurately, not just added', async () => {
    useEveryResource()
    mkdirSync(join(dir, 'acf', 'field-groups'), {recursive: true})
    writeFileSync(join(dir, 'acf', 'field-groups', '.keep'), '')
    writeFileSync(join(dir, 'acf', 'field-groups', 'group_1.json'), JSON.stringify({key: 'group_1', title: 'Old'}))

    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/acf/field-groups') return [{key: 'group_1', title: 'New'}]
      if (path === 'loopress/v1/forms') return [{id: 9, settings: {form_title: 'Gone'}}]
      if (path === 'loopress/v1/menu-locations') return {}
      if (path === 'loopress/v1/composer/json') return {composerJson: '{}'}
      if (path === 'loopress/v1/composer/lock') throw missingComposerLock()
      const themed = themeEndpoints(path)
      if (themed !== undefined) return themed
      return []
    })
    const {cmd, logs} = make([], get)

    const result = await cmd.run()

    expect(result.resources.acf?.changed.map((c) => c.id)).toEqual(['field-groups/group_1'])
    expect(result.resources.form?.removed).toEqual(['9'])
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('16 compared: 1 changed, 0 added, 1 removed'))
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('~ field-groups/group_1'))
  })

  it('isolates a failing resource but still exits non-zero so a CI gate never passes on it', async () => {
    useEveryResource()
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/snippets') throw new Error('boom')
      if (path === 'loopress/v1/menu-locations') return {}
      if (path === 'loopress/v1/composer/json') return {composerJson: '{}'}
      if (path === 'loopress/v1/composer/lock') throw missingComposerLock()
      const themed = themeEndpoints(path)
      if (themed !== undefined) return themed
      return []
    })
    const {cmd, logs} = make([], get)

    const result = await cmd.run()

    expect(result.resources.snippet?.error).toBe('boom')
    expect(result.resources.snippet?.added).toEqual([])
    expect(result.resources.snippet?.changed).toEqual([])
    expect(result.resources.snippet?.removed).toEqual([])
    expect(result.drift).toBe(false)
    expect(result.resources.form?.added).toEqual([]) // the other resources still ran
    expect(process.exitCode).toBe(2) // 2 = inconclusive, distinct from 1 = drift
    // 16, not 17: the failed resource is excluded from "compared".
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('15 compared: 0 changed, 0 added, 0 removed'))
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('inconclusive'))
  })

  // A site without a form plugin is the common case: a project without forms/ must not make every
  // `lps diff` inconclusive on it. Same for Global Styles on a classic theme without a tracked file.
  it('skips a resource the site lacks when the project does not use it', async () => {
    rmSync(join(dir, 'theme'), {force: true, recursive: true})
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/forms') throw new Error('Request failed (409) on https://x/wp-json/loopress/v1/forms: No supported form plugin is active')
      if (path === 'wp/v2/themes') return [{status: 'active', stylesheet: 'storefront', theme_supports: {}}]
      return baselineGet()(path)
    })
    const {cmd, logs} = make([], get, makeCapabilities({integrations: {form: false}, theme: {active: 'storefront', isBlock: false}}))

    const result = await cmd.run()

    expect(get).not.toHaveBeenCalledWith('loopress/v1/forms')
    expect(result.resources.form?.status).toBe('skipped')
    expect(result.resources['theme-style']?.status).toBe('skipped')
    expect(process.exitCode).not.toBe(2)
    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/Forms.*not configured, skipped/u))
    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/Theme styles.*not configured, skipped/u))
  })

  it('exits 0 on Light when the project uses none of what needs Full, Composer included', async () => {
    rmSync(join(dir, 'composer.json'))
    const get = baselineGet()
    const {cmd, logs} = make([], get, makeLightCapabilities())

    const result = await cmd.run()

    expect(get).not.toHaveBeenCalledWith('loopress/v1/hooks')
    expect(result.resources.composer?.status).toBe('skipped')
    expect(process.exitCode).toBe(0)
    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/Hooks.*not configured, skipped/u))
  })

  it('skips composer and menus the project does not use, though the site holds them', async () => {
    rmSync(join(dir, 'composer.json'))
    rmSync(join(dir, 'menus'), {force: true, recursive: true})
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/menu-locations') return {primary: 1}
      if (path === 'loopress/v1/composer/json') return {composerJson: '{"require":{}}'}
      if (path === 'loopress/v1/composer/lock') return {composerLock: '{}'}
      return themeEndpoints(path) ?? []
    })
    const {cmd, logs} = make([], get)

    const result = await cmd.run()

    expect(result.drift).toBe(false)
    expect(process.exitCode).toBe(0)
    expect(result.resources.composer?.status).toBe('skipped')
    expect(result.resources.menu?.status).toBe('skipped')
    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/Composer.*not configured, skipped/u))
    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/Menus.*not configured, skipped/u))
  })

  it('still reports menu locations when menus/ exists without menu-locations.json', async () => {
    rmSync(join(dir, 'menus', 'menu-locations.json'))
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/menu-locations') return {primary: 1}
      if (path === 'loopress/v1/composer/json') return {composerJson: '{}'}
      if (path === 'loopress/v1/composer/lock') throw missingComposerLock()
      return themeEndpoints(path) ?? []
    })
    const {cmd} = make([], get)

    const result = await cmd.run()

    expect(result.drift).toBe(true)
    expect(result.resources.menu?.removed).toEqual(['menu-locations'])
    expect(process.exitCode).toBe(1)
  })

  it('with --skip-unsupported, skips a used resource the site cannot hold, exits 0 and warns', async () => {
    mkdirSync(join(dir, 'forms'))
    writeFileSync(join(dir, 'forms', '.keep'), '')
    const get = baselineGet()
    const {cmd, logs} = make(['--skip-unsupported'], get, makeCapabilities({integrations: {form: false}}))

    const result = await cmd.run()

    expect(get).not.toHaveBeenCalledWith('loopress/v1/forms')
    expect(result.resources.form).toEqual({added: [], changed: [], reason: 'no supported form plugin is active on staging', removed: [], status: 'skipped'})
    expect(process.exitCode).toBe(0)
    expect(logs.log).toHaveBeenCalledWith(expect.stringMatching(/Forms.*no supported form plugin is active on staging, skipped$/u))
    expect(logs.warn).toHaveBeenCalledWith(expect.stringMatching(/Forms: no supported form plugin is active on staging\. Add wpforms-lite/u))
  })

  it('without --skip-unsupported, reports the capability reason for a used resource the site cannot hold, without asking the site', async () => {
    mkdirSync(join(dir, 'forms'))
    writeFileSync(join(dir, 'forms', '.keep'), '')
    const get = baselineGet()
    const {cmd} = make([], get, makeCapabilities({integrations: {form: false}}))

    const result = await cmd.run()

    expect(result.resources.form?.status).toBeUndefined()
    expect(result.resources.form?.error).toMatch(/^Not supported by staging: .*--skip-unsupported/u)
    expect(get).not.toHaveBeenCalledWith('loopress/v1/forms')
  })

  it('skips nothing when the capabilities cannot be read, so the run stays inconclusive (exit 2), not drift', async () => {
    useEveryResource()
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/forms') throw new Error('No supported form plugin is active')
      return baselineGet()(path)
    })
    const {cmd} = make([], get)
    ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/capabilities') throw new Error('Request failed (500)')
      return get(path)
    })

    const result = await cmd.run()

    expect(result.resources.form?.error).toBe('No supported form plugin is active')
    expect(process.exitCode).toBe(2)
  })

  it('still reports a missing plugin as inconclusive when the project uses that resource', async () => {
    mkdirSync(join(dir, 'forms'))
    writeFileSync(join(dir, 'forms', '.keep'), '')
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/forms') throw new Error('No supported form plugin is active')
      return baselineGet()(path)
    })
    const {cmd} = make([], get, makeCapabilities({integrations: {form: false}}))

    const result = await cmd.run()

    expect(result.resources.form?.error).toBe('Not supported by staging: no supported form plugin is active. Pass --skip-unsupported to leave it out of the comparison.')
    expect(process.exitCode).toBe(2)
  })

  it('prints a site-wide failure once instead of once per resource', async () => {
    useEveryResource()
    const down = 'Could not reach https://staging.acme.com: connection refused'
    const {cmd, logs} = make(
      [],
      vi.fn(async () => {
        throw new Error(down)
      }),
    )

    const result = await cmd.run()

    expect(result.resources.snippet?.error).toBe(down)
    expect(result.resources.composer?.error).toBe(down)
    const errorLines = logs.log.mock.calls.filter(([line]) => String(line).includes(down))
    expect(errorLines).toHaveLength(1)
    // Option needs no request without local options, so the failed ones are named.
    expect(errorLines[0]?.[0]).toContain('Snippets')
    expect(errorLines[0]?.[0]).not.toContain('Options')
    expect(process.exitCode).toBe(2)
  })

  it('labels the local side "local files" in the header', async () => {
    const {cmd, logs} = make([], baselineGet())

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('local files'))
  })

  it('reads local Composer files from an absolute rootDir instead of prefixing the cwd', async () => {
    // cwd is elsewhere; rootDir is the absolute project dir. join() would look under
    // <cwd>/<dir> and wrongly report composer.json as remote-only.
    vi.spyOn(process, 'cwd').mockReturnValue(tmpdir())
    const {cmd} = make([], baselineGet())

    const result = await cmd.run()

    expect(result.resources.composer?.removed).toEqual([])
    expect(result.resources.composer?.error).toBeUndefined()
  })

  it('stays silent on stdout in --json mode', async () => {
    const {cmd, logs} = make(['--json'], baselineGet())

    await cmd.run()

    expect(logs.log).not.toHaveBeenCalled()
  })

  it('compares only the resources named by --only', async () => {
    useEveryResource()
    const {cmd} = make(['--only', 'snippet', '--only', 'acf'], baselineGet())

    const result = await cmd.run()

    expect(Object.keys(result.resources).toSorted((a, b) => a.localeCompare(b))).toEqual(['acf', 'snippet'])
  })

  it('compares every resource except those named by --skip', async () => {
    useEveryResource()
    const {cmd} = make(['--skip', 'composer', '--skip', 'menu'], baselineGet())

    const result = await cmd.run()

    expect(Object.keys(result.resources)).not.toContain('composer')
    expect(Object.keys(result.resources)).not.toContain('menu')
    expect(Object.keys(result.resources)).toContain('snippet')
  })

  it('rejects --against pointing at the environment already being compared', async () => {
    const {cmd} = make(['--against', 'staging'], baselineGet())

    await expect(cmd.run()).rejects.toThrow('must be a different environment')
  })

  it('rejects --against naming an unknown environment', async () => {
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue(null)
    const {cmd} = make(['--against', 'ghost'], baselineGet())

    await expect(cmd.run()).rejects.toThrow('not found in this project')
  })

  it('rejects --against an environment with no configured token', async () => {
    vi.spyOn(configManager, 'getEnvironment').mockReturnValue({addedAt: '2024-01-01', name: 'staging2', type: 'staging', appPassword: '', url: 'https://x.com'})
    const {cmd} = make(['--against', 'staging2'], baselineGet())

    await expect(cmd.run()).rejects.toThrow(/No credentials configured/u)
  })

  it('renders diff patches with the real environment names, not blank labels', async () => {
    writeFileSync(join(dir, 'composer.json'), '{"a":2}\n')
    const get = vi.fn(async (path: string) => {
      if (path === 'loopress/v1/composer/json') return {composerJson: '{"a":1}\n'}
      if (path === 'loopress/v1/composer/lock') throw missingComposerLock()
      if (path === 'loopress/v1/menu-locations') return {}
      const themed = themeEndpoints(path)
      if (themed !== undefined) return themed
      return []
    })
    const {cmd, logs} = make([], get)

    await cmd.run()

    const output = logs.log.mock.calls.map((call) => String(call[0])).join('\n')
    // Checked as one contiguous block, not two separate toContain calls: the unified-diff
    // header carries the label after a tab (a blank labels object would drop it), the leading
    // 4 spaces are indentPatch's own indent, and the embedded "\n" between the two lines
    // confirms indentPatch joins with a real newline rather than concatenating everything.
    expect(output).toContain('    --- composer.json\tstaging (site)\n    +++ composer.json\tlocal')
  })

  describe('drift report', () => {
    const post = vi.mocked(got.post)

    function addLocalSnippet() {
      mkdirSync(join(dir, 'snippets'))
      writeFileSync(join(dir, 'snippets', '.keep'), '')
      writeFileSync(join(dir, 'snippets', '9-x.php'), '<?php\n\nreturn 1;')
      writeFileSync(join(dir, 'snippets', '9-x.json'), JSON.stringify({active: true, id: 9, name: 'X', type: 'php'}))
    }

    it('sends the drifted items, reduced to resource, id and change', async () => {
      process.env.LOOPRESS_TOKEN = 'tok'
      addLocalSnippet()
      const {cmd} = make([], baselineGet())

      await cmd.run()

      expect(post).toHaveBeenCalledOnce()
      const [url, options] = post.mock.calls[0] as unknown as [string, {headers: unknown; json: unknown; timeout: unknown}]
      expect(url).toMatch(/\/drift-reports$/u)
      expect(options.headers).toEqual({Authorization: 'Bearer tok'})
      expect(options.timeout).toEqual({request: 3000})
      expect(options.json).toEqual({
        exitCode: 1,
        items: [{change: 'added', id: '9', resource: 'snippet'}],
        status: 'drift',
        url: 'https://staging.acme.com',
      })
    })

    it('sends nothing for an environment not linked to Loopress, the result unchanged', async () => {
      process.env.LOOPRESS_TOKEN = 'tok'
      addLocalSnippet()
      const warn = vi.spyOn(ux, 'warn').mockImplementation(() => {})
      const {cmd} = make([], baselineGet())
      cmd.setup(makeEnv('staging', 'https://staging.acme.com'))

      const result = await cmd.run()

      expect(result.drift).toBe(true)
      expect(post).not.toHaveBeenCalled()
      expect(warn.mock.calls.length).toBeLessThanOrEqual(1)
    })

    it('sends a clean report with no items', async () => {
      process.env.LOOPRESS_TOKEN = 'tok'
      const {cmd} = make([], baselineGet())

      await cmd.run()

      expect(post.mock.calls[0]?.[1]).toMatchObject({json: {exitCode: 0, items: [], status: 'clean'}})
    })

    it('sends an inconclusive report when a resource could not be compared', async () => {
      useEveryResource()
      process.env.LOOPRESS_TOKEN = 'tok'
      const {cmd} = make(['--only', 'snippet'], vi.fn(async (path: string) => {
        if (path === 'loopress/v1/capabilities') return makeCapabilities()
        throw new Error('boom')
      }))

      await cmd.run()

      expect(post.mock.calls[0]?.[1]).toMatchObject({json: {exitCode: 2, status: 'inconclusive'}})
    })

    it('sends nothing without a token', async () => {
      addLocalSnippet()
      const {cmd} = make([], baselineGet())

      await cmd.run()

      expect(post).not.toHaveBeenCalled()
    })

    it('keeps the result and exit code when the request fails', async () => {
      process.env.LOOPRESS_TOKEN = 'tok'
      post.mockRejectedValueOnce(new Error('network down'))
      addLocalSnippet()
      const {cmd} = make([], baselineGet())

      const result = await cmd.run()

      expect(result.drift).toBe(true)
      expect(process.exitCode).toBe(1)
    })
  })

  it.each([
    ['--only', 'Unknown resource "nope" in --only.'],
    ['--skip', 'Unknown resource "nope" in --skip.'],
  ])('rejects an unknown resource in %s, naming the flag', async (flag, message) => {
    const {cmd} = make([flag, 'nope'], baselineGet())

    await expect(cmd.run()).rejects.toThrow(message)
  })

  describe('on Light, with a composer.json the project uses', () => {
    it('reports Composer as unsupported by the site', async () => {
      const {cmd} = make([], baselineGet(), makeLightCapabilities())

      const result = await cmd.run()

      expect(result.resources.composer?.error).toBe('Not supported by staging: Composer files need Loopress Full. Pass --skip-unsupported to leave it out of the comparison.')
    })

    it('skips Composer with --skip-unsupported, saying why', async () => {
      const {cmd} = make(['--skip-unsupported'], baselineGet(), makeLightCapabilities())

      const result = await cmd.run()

      expect(result.resources.composer).toEqual({added: [], changed: [], reason: 'Composer files need Loopress Full on staging', removed: [], status: 'skipped'})
    })
  })

  describe('Global Styles on a classic theme', () => {
    const classic = () =>
      vi.fn(async (path: string) => (path === 'wp/v2/themes' ? [{status: 'active', stylesheet: 'storefront', theme_supports: {}}] : baselineGet()(path)))

    it('counts as used only with a tracked Global Styles file, not any file in the theme directory', async () => {
      mkdirSync(join(dir, 'theme'))
      writeFileSync(join(dir, 'theme', 'notes.txt'), '')
      const {cmd} = make([], classic(), makeCapabilities({theme: {active: 'storefront', isBlock: false}}))

      const result = await cmd.run()

      expect(result.resources['theme-style']?.status).toBe('skipped')
    })

    it('skips a tracked Global Styles file the classic theme cannot hold, as push does', async () => {
      mkdirSync(join(dir, 'theme'))
      writeFileSync(join(dir, 'theme', 'storefront-global-styles.json'), '{}')
      const {cmd} = make([], classic(), makeCapabilities({theme: {active: 'storefront', isBlock: false}}))

      const result = await cmd.run()

      expect(result.resources['theme-style']?.status).toBe('skipped')
      expect(result.resources['theme-style']?.reason).not.toBe('not configured')
    })
  })

  describe('--against another environment', () => {
    function against(capabilities: ReturnType<typeof makeCapabilities>) {
      const get = vi.fn(async (path: string) => (path === 'loopress/v1/capabilities' ? capabilities : baselineGet()(path)))
      return {get, getAll: get, post: vi.fn(async (_path: string, body: {objects: unknown[]}) => body.objects)}
    }

    function makeAgainst(argv: string[], other: ReturnType<typeof against>) {
      vi.spyOn(configManager, 'getEnvironment').mockReturnValue(makeEnv('production', 'https://acme.com'))
      const made = make(['--against', 'production', ...argv], baselineGet())
      vi.spyOn(made.cmd as unknown as {wpForEnvironment: () => unknown}, 'wpForEnvironment').mockReturnValue(other)
      return made
    }

    it('reports a resource the project uses that the other site cannot hold, naming that site', async () => {
      mkdirSync(join(dir, 'forms'))
      writeFileSync(join(dir, 'forms', '.keep'), '')
      const {cmd} = makeAgainst([], against(makeCapabilities({integrations: {form: false}})))

      const result = await cmd.run()

      expect(result.resources.form?.error).toMatch(/^Not supported by production: no supported form plugin is active\./u)
    })

    it('skips a resource the project does not use when the other site cannot hold it', async () => {
      const {cmd} = makeAgainst([], against(makeCapabilities({integrations: {form: false}})))

      const result = await cmd.run()

      expect(result.resources.form?.status).toBe('skipped')
    })

    it('compares a resource the project does not use when both sites hold it, and sends no drift report', async () => {
      process.env.LOOPRESS_TOKEN = 'tok'
      const {cmd} = makeAgainst([], against(makeCapabilities()))

      const result = await cmd.run()

      expect(result.resources.form?.status).not.toBe('skipped')
      expect(got.post).not.toHaveBeenCalled()
    })
  })
})
