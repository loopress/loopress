import {existsSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen, writeLastSeen} from '../../../src/adapters/state/last-seen.js'
import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import Add from '../../../src/commands/option/add.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'

type AddInternals = {
  dryRun: boolean
  localConfig: {rootDir?: string}
  siteConfig: EnvironmentConfig
  wpClient: {get: ReturnType<typeof vi.fn>}
}

function makeCmd(argv: string[]) {
  const cmd = new Add(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const internals = cmd as unknown as AddInternals
  internals.siteConfig = makeEnv('staging', 'https://staging.acme.com')
  return {cmd, internals, logs}
}

describe('option add', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-option-add-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('writes a local file, defaulting readonly to false for an ordinary option', async () => {
    const {cmd, internals} = makeCmd(['wpseo_titles', '--path', dir])
    const get = vi.fn().mockResolvedValueOnce({autoload: 'no', name: 'wpseo_titles', value: {titleSep: '-'}})
    internals.wpClient = {get}

    await cmd.run()

    expect(get).toHaveBeenCalledWith('loopress/v1/options/wpseo_titles')
    const written = readJson(dir, 'wpseo_titles.json') as Record<string, unknown>
    expect(written).toMatchObject({autoload: 'no', name: 'wpseo_titles', readonly: false, value: {titleSep: '-'}})
  })

  it('tracks a core page pointer as a page path, not a raw ID', async () => {
    const {cmd, internals} = makeCmd(['page_on_front', '--path', dir])
    const get = vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'page_on_front', value: 'home'})
    internals.wpClient = {get}

    await cmd.run()

    expect(get).toHaveBeenCalledWith(expect.stringContaining('refs='))
    expect(readJson(dir, 'page_on_front.json')).toMatchObject({refs: {'.': 'page'}, value: 'home'})
  })

  it('refuses a reserved Windows name before any request to the site', async () => {
    const {cmd, internals} = makeCmd(['con', '--path', dir])
    const get = vi.fn()
    internals.wpClient = {get}

    await expect(cmd.run()).rejects.toThrow(/reserved Windows file name/u)
    expect(get).not.toHaveBeenCalled()
  })

  it('refuses a name padded with spaces before any request, and keeps an inner space as is', async () => {
    const padded = makeCmd([' page_on_front ', '--path', dir])
    const get = vi.fn()
    padded.internals.wpClient = {get}
    await expect(padded.cmd.run()).rejects.toThrow(/starts or ends with a space/u)
    expect(get).not.toHaveBeenCalled()

    const spaced = makeCmd(['my option é', '--path', dir])
    spaced.internals.wpClient = {get: vi.fn().mockResolvedValueOnce({autoload: 'no', name: 'my%20option%20%C3%A9', value: 1})}
    await spaced.cmd.run()
    expect(readJson(dir, 'my option é.json')).toMatchObject({name: 'my option é'})
  })

  it('never persists the remote revision field locally', async () => {
    const {cmd, internals} = makeCmd(['wpseo_titles', '--path', dir])
    const get = vi.fn().mockResolvedValueOnce({autoload: 'no', name: 'wpseo_titles', revision: 'abc123', value: {titleSep: '-'}})
    internals.wpClient = {get}

    await cmd.run()

    const written = readJson(dir, 'wpseo_titles.json') as Record<string, unknown>
    expect(written).not.toHaveProperty('revision')
  })

  // siteurl is environment-owned (see resources/option/format.ts's READONLY_BY_DEFAULT_OPTION_NAMES):
  // pushing a value copied from another environment would repoint the target site's own URL.
  it('defaults readonly to true for an environment-owned option like siteurl', async () => {
    const {cmd, internals} = makeCmd(['siteurl', '--path', dir])
    const get = vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'siteurl', value: 'https://example.com'})
    internals.wpClient = {get}

    await cmd.run()

    const written = readJson(dir, 'siteurl.json') as Record<string, unknown>
    expect(written.readonly).toBe(true)
  })

  it('refuses a name already owned by the plugin/theme resources, without calling the API', async () => {
    const {cmd, internals} = makeCmd(['active_plugins', '--path', dir])
    const get = vi.fn()
    internals.wpClient = {get}

    await expect(cmd.run()).rejects.toThrow('lps plugin')
    expect(get).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'active_plugins.json'))).toBe(false)
  })

  it('adds several names in one call, one entry per name', async () => {
    const {cmd, internals} = makeCmd(['wpseo_titles', 'blogdescription', '--path', dir])
    const get = vi.fn(async (url: string) =>
      url.endsWith('/blogdescription') ? {autoload: 'yes', name: 'blogdescription', value: 'Hi'} : {autoload: 'no', name: 'wpseo_titles', value: 1},
    )
    internals.wpClient = {get}

    const result = await cmd.run()

    expect(result).toMatchObject([{name: 'wpseo_titles', value: 1}, {name: 'blogdescription', value: 'Hi'}])
    expect(existsSync(join(dir, 'wpseo_titles.json'))).toBe(true)
    expect(existsSync(join(dir, 'blogdescription.json'))).toBe(true)
  })

  describe('with a refused name among valid ones', () => {
    afterEach(() => {
      process.exitCode = undefined
    })

    it('reports it, adds the others and exits non-zero under --json', async () => {
      const {cmd, internals} = makeCmd(['a_opt', 'active_plugins', 'missing_opt', 'b_opt', '--json', '--path', dir])
      // The snapshot lookup after each add reads through the same client: answer by URL.
      const get = vi.fn(async (url: string) => {
        if (url.endsWith('/missing_opt')) throw notFoundError()
        return {autoload: 'no', name: url.endsWith('/a_opt') ? 'a_opt' : 'b_opt', value: 1}
      })
      internals.wpClient = {get}

      const result = await cmd.run()

      expect(result).toHaveLength(4)
      expect(result[0]).toMatchObject({name: 'a_opt'})
      expect(result[1]).toMatchObject({error: expect.stringContaining('lps plugin'), name: 'active_plugins'})
      expect(result[2]).toMatchObject({error: expect.stringContaining('was not found'), name: 'missing_opt'})
      expect(result[3]).toMatchObject({name: 'b_opt'})
      expect(existsSync(join(dir, 'b_opt.json'))).toBe(true)
      expect(process.exitCode).toBe(1)
    })

    it('fails the command after trying every name without --json', async () => {
      const {cmd, internals} = makeCmd(['active_plugins', 'b_opt', '--path', dir])
      internals.wpClient = {get: vi.fn(async () => ({autoload: 'no', name: 'b_opt', value: 2}))}

      await expect(cmd.run()).rejects.toThrow('1 of 2 options could not be added')
      expect(existsSync(join(dir, 'b_opt.json'))).toBe(true)
    })
  })

  it('errors clearly when the option does not exist on the site', async () => {
    const {cmd, internals} = makeCmd(['does_not_exist', '--path', dir])
    const get = vi.fn().mockRejectedValueOnce(notFoundError())
    internals.wpClient = {get}

    await expect(cmd.run()).rejects.toThrow('was not found')
    expect(existsSync(join(dir, 'does_not_exist.json'))).toBe(false)
  })

  it('does not write anything on a dry run', async () => {
    const {cmd, internals} = makeCmd(['blogname', '--path', dir])
    internals.dryRun = true
    const get = vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'blogname', value: 'Hello'})
    internals.wpClient = {get}

    await cmd.run()

    expect(existsSync(join(dir, 'blogname.json'))).toBe(false)
  })

  it('logs where the option is tracked, flagging a readonly one', async () => {
    const ordinary = makeCmd(['wpseo_titles', '--path', dir])
    ordinary.internals.wpClient = {get: vi.fn().mockResolvedValueOnce({autoload: 'no', name: 'wpseo_titles', value: 1})}
    const owned = makeCmd(['siteurl', '--path', dir])
    owned.internals.wpClient = {get: vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'siteurl', value: 'x'})}

    await ordinary.cmd.run()
    await owned.cmd.run()

    expect(ordinary.logs.log).toHaveBeenCalledWith(`Tracking "wpseo_titles" at ${join(dir, 'wpseo_titles.json')}`)
    expect(owned.logs.log).toHaveBeenCalledWith(`Tracking "siteurl" (readonly: push will skip it, see the file to override) at ${join(dir, 'siteurl.json')}`)
  })

  it('names the file a dry run would write and the command to find names when not found', async () => {
    const dry = makeCmd(['blogname', '--path', dir])
    dry.internals.dryRun = true
    dry.internals.wpClient = {get: vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'blogname', value: 'Hello'})}
    const missing = makeCmd(['nope', '--path', dir])
    missing.internals.wpClient = {get: vi.fn().mockRejectedValueOnce(notFoundError())}

    await dry.cmd.run()

    expect(dry.logs.log).toHaveBeenCalledWith(`[dry-run] Would track "blogname" at ${join(dir, 'blogname.json')}`)
    await expect(missing.cmd.run()).rejects.toThrow('Option "nope" was not found on https://staging.acme.com. Run `lps option list` to see available names.')
  })

  it('rethrows a failure other than a 404', async () => {
    const {cmd, internals} = makeCmd(['blogname', '--path', dir])
    internals.wpClient = {get: vi.fn().mockRejectedValueOnce(new Error('Server Error', {cause: {response: {statusCode: 500}}}))}

    await expect(cmd.run()).rejects.toThrow('Server Error')
  })

  // H4: the site's value of a newly tracked option is no outside change, the next push goes on.
  it('adds the value it read to the baseline of the outside-edits guard, keeping the other options', async () => {
    await writeLastSeen(dir, 'option', 'staging', {keys: ['blogname'], state: new Map([['blogname', {autoload: 'on', value: 'Site'}]])})
    const {cmd, internals} = makeCmd(['blogdescription', '--path', join(dir, 'options')])
    internals.localConfig = {rootDir: dir}
    internals.wpClient = {get: vi.fn().mockResolvedValueOnce({autoload: 'on', name: 'blogdescription', revision: 'r1', value: 'Tagline'})}

    await cmd.run()

    const seen = await readLastSeen(dir, 'option', 'staging')
    expect([...(seen?.keys ?? [])]).toEqual(['blogdescription', 'blogname'])
    expect(Object.fromEntries(seen?.state ?? [])).toEqual({
      blogdescription: {autoload: 'on', value: 'Tagline'},
      blogname: {autoload: 'on', value: 'Site'},
    })
  })

  it('adds to the newest baseline, a snapshot newer than the last-seen record', async () => {
    await writeLastSeen(dir, 'option', 'staging', {keys: ['blogname'], state: new Map([['blogname', {autoload: 'on', value: 'A'}]])})
    await new Promise((done) => {
      setTimeout(done, 5)
    })
    await writeSnapshot({afterState: new Map([['blogname', {autoload: 'on', value: 'B'}]]), beforeState: new Map(), environment: 'staging', resource: 'option', rootDir: dir})
    const {cmd, internals} = makeCmd(['blogdescription', '--path', join(dir, 'options')])
    internals.localConfig = {rootDir: dir}
    internals.wpClient = {get: vi.fn().mockResolvedValueOnce({autoload: 'on', name: 'blogdescription', value: 'Tagline'})}

    await cmd.run()

    const seen = await readLastSeen(dir, 'option', 'staging')
    expect(seen?.state?.get('blogname')).toEqual({autoload: 'on', value: 'B'})
  })

  it('records no baseline when there is none to add to', async () => {
    const {cmd, internals} = makeCmd(['blogdescription', '--path', join(dir, 'options')])
    internals.localConfig = {rootDir: dir}
    internals.wpClient = {get: vi.fn().mockResolvedValueOnce({autoload: 'on', name: 'blogdescription', value: 'Tagline'}).mockRejectedValue(notFoundError())}

    await cmd.run()

    expect(await readLastSeen(dir, 'option', 'staging')).toBeUndefined()
  })
})
