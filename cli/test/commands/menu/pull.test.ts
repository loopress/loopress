import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import Pull from '../../../src/commands/menu/pull.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'

// Every key counts as held by the site at the last pull: these tests are about the deletion
// itself, the last-seen rules have their own tests (test/adapters/state/last-seen.test.ts).
vi.mock('../../../src/adapters/state/last-seen.js', () => ({
  readLastSeen: async () => ({keys: {has: () => true}, updatedAt: ''}),
  async writeLastSeen() {},
}))


const menu = {items: [], name: 'Main Menu', revision: 'abc123', slug: 'main', warnings: []}

describe('menu pull', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-menu-pull-test-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('run', () => {
    function makeRunCmd(argv: string[] = []) {
      const cmd = new Pull(argv, fakeOclifConfig)
      const internals = cmd as unknown as {localConfig: LoopressLocalConfig; siteConfig: EnvironmentConfig}
      internals.localConfig = {rootDir: dir}
      // A temp directory is outside Git, where the pull plan protects every existing file: these
      // tests are about the orphans, the guard has its own (test/core/pull-plan*.test.ts).
      Object.assign(internals, {overwrite: true})
      internals.siteConfig = makeEnv('production', 'https://acme.com')
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockImplementation(async (path: string) => {
        if (path === 'loopress/v1/menus') return [menu]
        if (path === 'loopress/v1/menu-locations') return {primary: 'main'}
        return []
      })
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get}
      return {cmd, get, logs}
    }

    it('writes each menu to <slug>.json and locations to menu-locations.json', async () => {
      const {cmd} = makeRunCmd()

      await cmd.run()

      expect(readJson(dir, 'menus', 'main.json')).toEqual({
        items: [],
        name: 'Main Menu',
        slug: 'main',
      })
      expect(readJson(dir, 'menus', 'menu-locations.json')).toEqual({primary: 'main'})
    })

    it('leaves a file that differs only by an old "warnings" key as it is', async () => {
      mkdirSync(join(dir, 'menus'))
      const file = join(dir, 'menus', 'main.json')
      const old = '{"slug": "main", "name": "Main Menu", "items": [], "warnings": []}'
      writeFileSync(file, old)

      await makeRunCmd().cmd.run()

      expect(readFileSync(file, 'utf8')).toBe(old)
    })

    it('never persists revision or warnings, server bookkeeping not tracked configuration', async () => {
      const {cmd} = makeRunCmd()

      await cmd.run()

      const written = readJson(dir, 'menus', 'main.json') as Record<string, unknown>
      expect(written).not.toHaveProperty('revision')
      expect(written).not.toHaveProperty('warnings')
    })

    it('removes a local menu file whose slug is no longer present remotely', async () => {
      mkdirSync(join(dir, 'menus'), {recursive: true})
      writeFileSync(join(dir, 'menus', 'gone.json'), '{}')
      const {cmd} = makeRunCmd()

      await cmd.run()

      expect(existsSync(join(dir, 'menus', 'gone.json'))).toBe(false)
    })

    it('warns for every menu-level warning returned by the server', async () => {
      const {cmd, get, logs} = makeRunCmd()
      get.mockImplementation(async (path: string) => {
        if (path === 'loopress/v1/menus') return [{...menu, warnings: ['item 4 references a deleted page']}]
        if (path === 'loopress/v1/menu-locations') return {}
        return []
      })

      await cmd.run()

      expect(logs.warn).toHaveBeenCalledWith('main: item 4 references a deleted page')
    })

    // The "menu-locations" basename is reserved for menu-locations.json (see LOCATIONS_FILE_BASENAME):
    // a menu that happens to have that slug would otherwise silently collide with it.
    it('skips and warns about a menu whose slug is literally "menu-locations"', async () => {
      const {cmd, get, logs} = makeRunCmd()
      get.mockImplementation(async (path: string) => {
        if (path === 'loopress/v1/menus') return [{...menu, slug: 'menu-locations'}]
        if (path === 'loopress/v1/menu-locations') return {}
        return []
      })

      await cmd.run()

      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('reserved'))
      expect(existsSync(join(dir, 'menus', 'menu-locations.json'))).toBe(false)
    })

    it('writes no locations file for a theme that registers none', async () => {
      const {cmd, get} = makeRunCmd()
      get.mockImplementation(async (path: string) => (path === 'loopress/v1/menus' ? [menu] : {}))

      await cmd.run()

      expect(existsSync(join(dir, 'menus', 'menu-locations.json'))).toBe(false)
    })

    it('keeps the locations file once the theme registers none', async () => {
      await makeRunCmd().cmd.run()
      expect(existsSync(join(dir, 'menus', 'menu-locations.json'))).toBe(true)

      const {cmd, get} = makeRunCmd()
      get.mockImplementation(async (path: string) => (path === 'loopress/v1/menus' ? [menu] : {}))
      await cmd.run()

      expect(readJson(dir, 'menus', 'menu-locations.json')).toEqual({primary: 'main'})
      expect(existsSync(join(dir, 'menus', 'main.json'))).toBe(true)
    })

    it('does not write anything on a dry run', async () => {
      const {cmd, logs} = makeRunCmd()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true

      await cmd.run()

      expect(existsSync(join(dir, 'menus', 'main.json'))).toBe(false)
      expect(existsSync(join(dir, 'menus', 'menu-locations.json'))).toBe(false)
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('[dry-run]'))
    })

    it('logs every step, returns the path and keeps an existing menu-locations.json out of the orphans', async () => {
      mkdirSync(join(dir, 'menus'), {recursive: true})
      writeFileSync(join(dir, 'menus', 'menu-locations.json'), '{}')
      const {cmd, logs} = makeRunCmd(['--yes'])
      const path = join(dir, 'menus')

      expect(await cmd.run()).toEqual({path, status: 'success'})

      expect(readFileSync(join(path, 'main.json'), 'utf8')).toBe('{\n  "items": [],\n  "name": "Main Menu",\n  "slug": "main"\n}\n')
      expect(readFileSync(join(path, 'menu-locations.json'), 'utf8')).toBe('{\n  "primary": "main"\n}\n')
      expect(logs.log.mock.calls.map(([line]) => line)).toEqual([
        'Pulling nav menus from https://acme.com',
        `Menus path: ${path}`,
        `Pulled 1 menu(s) to ${path}`,
        `Pulled locations to ${join(path, 'menu-locations.json')}`,
      ])
    })

    it('says what it would pull on a dry run, without the server warnings', async () => {
      const {cmd, get, logs} = makeRunCmd()
      get.mockImplementation(async (path: string) => (path === 'loopress/v1/menus' ? [{...menu, warnings: ['broken link']}] : {primary: null}))
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      const path = join(dir, 'menus')

      expect(await cmd.run()).toEqual({path, status: 'dry-run'})

      expect(logs.log).toHaveBeenCalledWith(`[dry-run] Would pull 1 menu(s) to ${path}`)
      expect(logs.log).toHaveBeenCalledWith(`[dry-run] Would pull locations to ${join(path, 'menu-locations.json')}`)
      expect(logs.warn).not.toHaveBeenCalled()
    })
  })
})
