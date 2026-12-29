import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../../src/adapters/files/loopress-config.js'
import {writeLastSeen} from '../../../../src/adapters/state/last-seen.js'
import Push from '../../../../src/commands/theme/style/push.js'
import {type EnvironmentConfig} from '../../../../src/types/config.js'
import {answerThemes} from '../../../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../../../helpers/oclif.js'
import {makeEnv} from '../../../helpers/project-fixtures.js'

class TestPush extends Push {
  protected override async guardProductionPush(): Promise<void> {}
  protected override async recordDeployment(): Promise<void> {}

  setup(config: LoopressLocalConfig, siteConfig: EnvironmentConfig, dryRun = false) {
    this.localConfig = config
    this.siteConfig = siteConfig
    this.dryRun = dryRun
  }
}

function activeTheme(stylesheet: string, options: {isBlockTheme?: boolean; withLink?: boolean} = {}) {
  const {isBlockTheme = true, withLink = true} = options
  return {
    _links: withLink ? {'wp:user-global-styles': [{href: 'https://acme.com/wp-json/wp/v2/global-styles/99'}]} : undefined,
    status: 'active',
    stylesheet,
    theme_supports: {'block-templates': isBlockTheme},
  }
}

function make(config: LoopressLocalConfig, argv: string[] = [], dryRun = false) {
  const cmd = new TestPush(argv, fakeOclifConfig)
  cmd.setup(config, makeEnv('production', 'https://acme.com'), dryRun)
  const logs = silenceLogs(cmd)
  const get = vi.fn()
  const post = vi.fn().mockResolvedValue({})
  ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post}
  return {cmd, get, logs, post}
}

describe('theme style push', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-theme-styles-push-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('posts the local settings/styles to the resolved editable global styles id', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    writeFileSync(
      join(dir, 'theme', 'twentytwentyfour-global-styles.json'),
      JSON.stringify({settings: {color: {palette: []}}, styles: {}}),
    )
    const {cmd, get, post} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('twentytwentyfour')]))

    await cmd.run()

    expect(post).toHaveBeenCalledWith('wp/v2/global-styles/99', {settings: {color: {palette: []}}, styles: {}})
  })

  it('fails clearly when no local file exists for the active theme', async () => {
    const {cmd, get} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('twentytwentyfour')]))

    await expect(cmd.run()).rejects.toThrow(/Run `lps theme style pull` first/u)
  })

  it('fails clearly when the active theme is a classic theme', async () => {
    const {cmd, get} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('astra', {isBlockTheme: false})]))

    await expect(cmd.run()).rejects.toThrow(/classic theme/u)
  })

  it('fails clearly when the editable global styles id cannot be resolved', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'twentytwentyfour-global-styles.json'), JSON.stringify({settings: {}, styles: {}}))
    const {cmd, get} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('twentytwentyfour', {withLink: false})]))

    await expect(cmd.run()).rejects.toThrow(/Could not resolve the editable Global Styles post/u)
  })

  it('does not call the API on a dry run', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'twentytwentyfour-global-styles.json'), JSON.stringify({settings: {}, styles: {}}))
    const {cmd, get, post} = make({rootDir: dir}, [], true)
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('twentytwentyfour')]))

    await cmd.run()

    expect(post).not.toHaveBeenCalled()
  })

  it('says on a dry run what the push would do: nothing for an empty file on an uncustomized site', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'tt4-global-styles.json'), '{}')
    const {cmd, get, logs} = make({rootDir: dir}, [], true)
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('tt4')]))

    expect((await cmd.run()).changes).toEqual([{id: 'tt4', status: 'unchanged'}])

    expect(logs.log).toHaveBeenCalledWith('[dry-run] unchanged: tt4')
    expect(logs.log).not.toHaveBeenCalledWith('[dry-run] created: tt4')
  })

  it('writes nothing when the site already holds the file, like an empty file on an uncustomized site', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    const file = join(dir, 'theme', 'tt4-global-styles.json')
    writeFileSync(file, '{}')
    const {cmd, get, logs, post} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('tt4')]))

    expect(await cmd.run()).toEqual({file, status: 'success'})

    expect(post).not.toHaveBeenCalledWith('wp/v2/global-styles/99', expect.anything())
    expect(logs.log).toHaveBeenCalledWith('Global Styles: 1 unchanged')
  })

  it('defaults missing settings and styles, logs the file and returns it', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    const file = join(dir, 'theme', 'tt4-global-styles.json')
    writeFileSync(file, JSON.stringify({styles: {color: {text: 'red'}}}))
    const {cmd, get, logs, post} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('tt4')]))

    expect(await cmd.run()).toEqual({file, status: 'success'})

    expect(post).toHaveBeenCalledWith('wp/v2/global-styles/99', {settings: {}, styles: {color: {text: 'red'}}})
    expect(logs.log).toHaveBeenCalledWith('Pushing Global Styles to https://acme.com')
    expect(logs.log).toHaveBeenCalledWith(`Pushed: ${file}`)
  })

  it('refuses a misspelled top-level key before any request', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'tt4-global-styles.json'), JSON.stringify({settings: {}, stlyes: {color: {}}}))
    const {cmd, get, post} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('tt4')]))

    await expect(cmd.run()).rejects.toThrow('unknown key: "stlyes"')

    expect(post).not.toHaveBeenCalled()
  })

  it('rethrows a read error other than a missing file', async () => {
    mkdirSync(join(dir, 'theme', 'tt4-global-styles.json'), {recursive: true})
    const {cmd, get, post} = make({rootDir: dir})
    get.mockImplementation(async (path: string) => answerThemes(path, [activeTheme('tt4')]))

    await expect(cmd.run()).rejects.toThrow(/EISDIR/u)
    expect(post).not.toHaveBeenCalled()
  })

  it('previews only the active theme file on a dry run', async () => {
    mkdirSync(join(dir, 'theme'), {recursive: true})
    const file = join(dir, 'theme', 'tt4-global-styles.json')
    writeFileSync(file, JSON.stringify({settings: {}, styles: {color: {text: 'red'}}}))
    writeFileSync(join(dir, 'theme', 'other-global-styles.json'), JSON.stringify({settings: {}, styles: {}}))
    const {cmd, get, post} = make({rootDir: dir}, [], true)
    get.mockImplementation(async (path: string) => (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities' ? answerThemes(path, [activeTheme('tt4')]) : {settings: {}, styles: {}}))

    const result = await cmd.run()

    expect(result).toEqual({changes: [{id: 'tt4', site: expect.any(String), status: 'changed'}], file, status: 'dry-run'})
    expect(post).not.toHaveBeenCalled()
  })

  // An empty file has no state entry (diff stays quiet on an uncustomized site), but pushing it
  // clears the site's customizations: the outside-edits guard and the dry run must see it.
  describe('an empty file, a reset', () => {
    function siteHolds(get: ReturnType<typeof make>['get'], styles: Record<string, unknown>) {
      get.mockImplementation(async (path: string) => (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities' ? answerThemes(path, [activeTheme('tt4')]) : {settings: {}, styles}))
    }

    beforeEach(() => {
      mkdirSync(join(dir, 'theme'), {recursive: true})
      writeFileSync(join(dir, 'theme', 'tt4-global-styles.json'), JSON.stringify({settings: {}, styles: {}}))
    })

    it('stops before clearing styles changed on the site outside Loopress', async () => {
      await writeLastSeen(dir, 'theme-style', 'production', {keys: ['tt4'], state: new Map([['tt4', {settings: {}, styles: {color: {text: 'red'}}}]])})
      const {cmd, get, post} = make({rootDir: dir})
      siteHolds(get, {color: {text: 'blue'}})

      await expect(cmd.run()).rejects.toThrow(/outside Loopress.*overwrite: tt4/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('previews a reset of a customized site as a change', async () => {
      const {cmd, get} = make({rootDir: dir}, [], true)
      siteHolds(get, {color: {text: 'red'}})

      expect(await cmd.run()).toMatchObject({changes: [{id: 'tt4', status: 'changed'}], status: 'dry-run'})
    })

    it('previews a reset of an uncustomized site as unchanged', async () => {
      const {cmd, get} = make({rootDir: dir}, [], true)
      siteHolds(get, {})

      expect(await cmd.run()).toMatchObject({changes: [{id: 'tt4', status: 'unchanged'}], status: 'dry-run'})
    })
  })
})
