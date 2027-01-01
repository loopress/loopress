import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../../src/adapters/files/loopress-config.js'
import {readLastSeen} from '../../../../src/adapters/state/last-seen.js'
import Pull from '../../../../src/commands/theme/style/pull.js'
import {type EnvironmentConfig} from '../../../../src/types/config.js'
import {answerThemes} from '../../../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../../../helpers/oclif.js'
import {makeEnv} from '../../../helpers/project-fixtures.js'
import {readJson} from '../../../helpers/read-json.js'

type PullInternals = {
  dryRun: boolean
  localConfig: LoopressLocalConfig
  overwrite: boolean
  siteConfig: EnvironmentConfig
  wpClient: {get: ReturnType<typeof vi.fn>}
}

function activeTheme(stylesheet: string, isBlockTheme = true) {
  return {
    _links: {'wp:user-global-styles': [{href: `https://acme.com/wp-json/wp/v2/global-styles/7`}]},
    status: 'active',
    stylesheet,
    theme_supports: {'block-templates': isBlockTheme},
  }
}

describe('theme style pull', () => {
  let dir: string

  function make(dryRun: boolean, localConfig: LoopressLocalConfig = {}) {
    const cmd = new Pull([], fakeOclifConfig)
    const internals = cmd as unknown as PullInternals
    internals.dryRun = dryRun
    internals.localConfig = localConfig
    internals.siteConfig = makeEnv('production', 'https://acme.com')
    const logs = silenceLogs(cmd)
    const get = vi.fn()
    internals.wpClient = {get}
    return {cmd, get, internals, logs}
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-theme-styles-pull-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('writes the active theme Global Styles to <stylesheet>-global-styles.json', async () => {
    const {cmd, get} = make(false, {rootDir: dir})
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities') return answerThemes(path, [activeTheme('twentytwentyfour')])
      return {settings: {color: {palette: []}}, styles: {}}
    })

    await cmd.run()

    const written = readJson(dir, 'theme', 'twentytwentyfour-global-styles.json')
    expect(written).toEqual({settings: {color: {palette: []}}, styles: {}})
  })

  it('records no baseline for empty styles it pulled, even if the site changed since', async () => {
    const {cmd, get, internals} = make(false, {rootDir: dir})
    let reads = 0
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities') return answerThemes(path, [activeTheme('twentytwentyfour')])
      reads++
      // Edited in the Site Editor between the pull's read and its baseline record.
      return reads === 1 ? {settings: {}, styles: {}} : {settings: {}, styles: {color: {text: 'red'}}}
    })

    await cmd.run()

    const seen = await readLastSeen(dir, 'theme-style', internals.siteConfig.name)
    expect(seen?.keys.has('twentytwentyfour')).toBe(true)
    expect(seen?.state?.has('twentytwentyfour')).toBe(false)
  })

  it('fails clearly when the active theme is a classic theme', async () => {
    const {cmd, get} = make(false, {rootDir: dir})
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities') return answerThemes(path, [activeTheme('astra', false)])
      return {}
    })

    await expect(cmd.run()).rejects.toThrow(/classic theme/u)
  })

  it('writes nothing on a dry run', async () => {
    const {cmd, get, logs} = make(true, {rootDir: dir})
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities') return answerThemes(path, [activeTheme('twentytwentyfour')])
      return {settings: {}, styles: {}}
    })

    await cmd.run()

    expect(existsSync(join(dir, 'theme'))).toBe(false)
    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('[dry-run]'))
  })

  it('drops the id and _links bookkeeping fields from the written file', async () => {
    const {cmd, get} = make(false, {rootDir: dir})
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities') return answerThemes(path, [activeTheme('twentytwentyfour')])
      return {_links: {self: [{href: 'x'}]}, id: 9, settings: {}, styles: {}}
    })

    await cmd.run()

    const written = readJson(dir, 'theme', 'twentytwentyfour-global-styles.json')
    expect(written).toEqual({settings: {}, styles: {}})
  })

  it('keeps the $schema and version of the file when the styles changed on the site', async () => {
    const header = {$schema: 'https://schemas.wp.org/trunk/theme.json', version: 3}
    mkdirSync(join(dir, 'theme'))
    writeFileSync(join(dir, 'theme', 'twentytwentyfour-global-styles.json'), JSON.stringify({...header, styles: {color: {text: 'red'}}}))
    const {cmd, get, internals} = make(false, {rootDir: dir})
    // The file is in no Git repository: the pull only rewrites it when told to.
    internals.overwrite = true
    get.mockImplementation(async (path: string) => {
      if (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities') return answerThemes(path, [activeTheme('twentytwentyfour')])
      return {settings: {}, styles: {color: {text: 'blue'}}}
    })

    await cmd.run()

    const written = readJson(dir, 'theme', 'twentytwentyfour-global-styles.json')
    expect(written).toEqual({...header, settings: {}, styles: {color: {text: 'blue'}}})
  })
})
