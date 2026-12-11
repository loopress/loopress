import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Pull from '../../../src/commands/option/pull.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {type LocalOption} from '../../../src/utils/option-format.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'

type PullInternals = {
  dryRun: boolean
  pullOption(dir: string, option: LocalOption): Promise<'skipped' | LocalOption | null>
  siteConfig: EnvironmentConfig
  wpClient: {get: ReturnType<typeof vi.fn>}
}

function makeCmd(argv: string[]) {
  const cmd = new Pull(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const internals = cmd as unknown as PullInternals
  internals.siteConfig = makeEnv('staging', 'https://staging.acme.com')
  return {cmd, internals, logs}
}

function notFound(): Error {
  return new Error('Not Found', {cause: {response: {statusCode: 404}}})
}

describe('option pull', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-option-pull-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('pullOption', () => {
    it('writes the refreshed value, preserving the local readonly flag', async () => {
      const {internals} = makeCmd([])
      const get = vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'wpseo_titles', value: {new: true}})
      internals.wpClient = {get}

      const result = await internals.pullOption(dir, {autoload: 'no', name: 'wpseo_titles', readonly: true, value: {old: true}})

      expect(get).toHaveBeenCalledWith('loopress/v1/options/wpseo_titles')
      expect(result).toMatchObject({autoload: 'yes', name: 'wpseo_titles', readonly: true, value: {new: true}})
      const written = readJson(dir, 'wpseo_titles.json') as Record<string, unknown>
      expect(written).toMatchObject({readonly: true, value: {new: true}})
    })

    it('asks for declared refs as paths and keeps them in the file', async () => {
      const {internals} = makeCmd([])
      const get = vi.fn().mockResolvedValueOnce({autoload: 'yes', name: 'edd_settings', value: {purchase_page: 'checkout'}})
      internals.wpClient = {get}
      const refs = {purchase_page: 'page'}

      await internals.pullOption(dir, {autoload: 'yes', name: 'edd_settings', refs, value: {purchase_page: 'checkout'}})

      expect(get).toHaveBeenCalledWith(`loopress/v1/options/edd_settings?refs=${encodeURIComponent('{"purchase_page":"page"}')}`)
      const written = readJson(dir, 'edd_settings.json') as Record<string, unknown>
      expect(written).toMatchObject({refs, value: {purchase_page: 'checkout'}})
    })

    it('returns null (does not write) when the option 404s on this environment', async () => {
      const {internals} = makeCmd([])
      const get = vi.fn().mockRejectedValueOnce(notFound())
      internals.wpClient = {get}

      const result = await internals.pullOption(dir, {autoload: 'yes', name: 'ghost', value: 'x'})

      expect(result).toBeNull()
      expect(existsSync(join(dir, 'ghost.json'))).toBe(false)
    })

    it('rethrows any non-404 error', async () => {
      const {internals} = makeCmd([])
      const get = vi.fn().mockRejectedValueOnce(new Error('boom'))
      internals.wpClient = {get}

      await expect(internals.pullOption(dir, {autoload: 'yes', name: 'blogname', value: 'x'})).rejects.toThrow('boom')
    })
  })

  describe('run', () => {
    it('logs and returns early when nothing is tracked locally', async () => {
      const {cmd, internals, logs} = makeCmd([dir])
      const get = vi.fn()
      internals.wpClient = {get}

      const result = await cmd.run()

      expect(get).not.toHaveBeenCalled()
      expect(result).toEqual([])
      expect(logs.log).toHaveBeenCalledWith('Nothing tracked locally. Run `lps option add <name>` first.')
    })

    it('removes the local file for a tracked option no longer found on WordPress', async () => {
      writeFileSync(join(dir, 'ghost.json'), JSON.stringify({autoload: 'yes', name: 'ghost', value: 'x'}))
      const {cmd, internals} = makeCmd([dir, '--yes'])
      internals.wpClient = {get: vi.fn().mockRejectedValueOnce(notFound())}

      await cmd.run()

      expect(existsSync(join(dir, 'ghost.json'))).toBe(false)
    })

    it('skips an option whose page reference is gone, warns with its name, and still pulls the others', async () => {
      const front = {autoload: 'yes', name: 'page_on_front', refs: {'.': 'page'}, value: 'home'}
      writeFileSync(join(dir, 'page_on_front.json'), JSON.stringify(front))
      writeFileSync(join(dir, 'blogname.json'), JSON.stringify({autoload: 'yes', name: 'blogname', value: 'Old'}))
      const {cmd, internals, logs} = makeCmd([dir, '--yes'])
      const gone = new Error('Unprocessable', {cause: {response: {body: JSON.stringify({error: '"." holds "page" ID 42, which does not exist on this environment.'}), statusCode: 422}}})
      internals.wpClient = {
        get: vi.fn(async (url: string) => (url.startsWith('loopress/v1/options/page_on_front') ? Promise.reject(gone) : Promise.resolve({autoload: 'yes', name: 'blogname', value: 'New'}))),
      }

      await cmd.run()

      expect(logs.warn).toHaveBeenCalledWith(expect.stringMatching(/^page_on_front: ".*ID 42.*Not pulled, the local file is left as is\.$/u))
      expect(readJson(dir, 'page_on_front.json')).toEqual(front)
      expect(readJson(dir, 'blogname.json')).toMatchObject({value: 'New'})
    })

    it('does not call the API on a dry run', async () => {
      writeFileSync(join(dir, 'blogname.json'), JSON.stringify({autoload: 'yes', name: 'blogname', value: 'Old'}))
      const {cmd, internals} = makeCmd([dir])
      internals.dryRun = true
      const get = vi.fn()
      internals.wpClient = {get}

      await cmd.run()

      expect(get).not.toHaveBeenCalled()
    })

    it('refreshes what exists, drops what does not, warns about a broken file and logs every step', async () => {
      writeFileSync(join(dir, 'blogname.json'), JSON.stringify({autoload: 'yes', name: 'blogname', readonly: true, value: 'Old'}))
      writeFileSync(join(dir, 'ghost.json'), JSON.stringify({autoload: 'yes', name: 'ghost', value: 'x'}))
      writeFileSync(join(dir, 'broken.json'), '{nope')
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {
        get: vi.fn(async (path: string) => {
          if (path.includes('ghost')) throw notFound()
          return {autoload: 'no', name: 'blogname', value: 'New'}
        }),
      }

      const result = await cmd.run()

      expect(result).toEqual([{autoload: 'no', name: 'blogname', readonly: true, value: 'New'}])
      expect(readFileSync(join(dir, 'blogname.json'), 'utf8')).toBe(
        '{\n  "autoload": "no",\n  "name": "blogname",\n  "value": "New",\n  "readonly": true\n}\n',
      )
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('broken.json'))
      expect(logs.log).toHaveBeenCalledWith('Pulling tracked options from https://staging.acme.com')
      expect(logs.log).toHaveBeenCalledWith(`Options path: ${dir}`)
      expect(logs.log).toHaveBeenCalledWith('Pulled: blogname')
      expect(logs.log).not.toHaveBeenCalledWith('Pulled: ghost')
      expect(logs.log).toHaveBeenCalledWith('Pulled 1 option')
    })

    it('lists what it would refresh on a dry run', async () => {
      writeFileSync(join(dir, 'blogname.json'), JSON.stringify({autoload: 'yes', name: 'blogname', value: 'Old'}))
      writeFileSync(join(dir, 'home.json'), JSON.stringify({autoload: 'yes', name: 'home', value: 'x'}))
      const {cmd, internals, logs} = makeCmd([dir])
      internals.dryRun = true
      internals.wpClient = {get: vi.fn()}

      const result = await cmd.run()

      expect(result.map((option) => option.name)).toEqual(['blogname', 'home'])
      expect(logs.log).toHaveBeenCalledWith('[dry-run] Would refresh 2 options: blogname, home')
    })
  })
})
