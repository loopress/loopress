import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, relative} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {
  activateExclusions,
  environmentExcludes,
  globToRegExp,
  hasExclusions,
  heldBackPaths,
  isExcluded,
  matchesAny,
  withoutExcluded,
  withoutExclusions,
} from '../../../src/adapters/files/exclude.js'
import {readdirTolerant, walkFiles} from '../../../src/adapters/files/readdir-tolerant.js'

describe('globToRegExp', () => {
  it.each([
    ['cpt/games.json', 'cpt/games.json', true],
    ['cpt/games.json', 'cpt/other.json', false],
    ['theme/templates/*-games.html', 'theme/templates/single-games.html', true],
    ['theme/templates/*-games.html', 'theme/templates/sub/single-games.html', false],
    ['hooks/**/*.php', 'hooks/a/b/c.php', true],
    ['hooks/**/*.php', 'hooks/c.php', true],
    ['hooks/?.php', 'hooks/a.php', true],
    ['./meta/games.json', 'meta/games.json', true],
    ['meta/games.json', 'meta/gamesxjson', false],
    ['  hooks/a.php  ', 'hooks/a.php', true],
    ['hooks/feature///', 'hooks/feature', true],
    ['hooks/**', 'hooks/a/b.php', true],
    ['hooks/**', 'other/hooks/a.php', false],
    ['**/x.php', 'a/b/x.php', true],
    ['**/x.php', 'x.php', true],
    ['**/x.php', 'a/bx.php', false],
    ['a**b', 'a/c/b', true],
    ['*.php', 'a/b.php', false],
    ['?', '/', false],
    ['?', 'ab', false],
    ['x/./y', 'x/./y', true],
    ['x/./y', 'x/y', false],
    ['a.b', 'axb', false],
    ['a(b)+[c]{1}|^$', 'a(b)+[c]{1}|^$', true],
    ['games', 'xgames', false],
    ['games', 'gamesx', false],
    ['*', '', true],
  ])('%s against %s is %s', (glob, path, expected) => {
    expect(globToRegExp(glob).test(path)).toBe(expected)
  })
})

describe('globToRegExp source', () => {
  it.each([
    ['hooks/**/*.php', String.raw`^hooks/(?:.*/)?[^/]*\.php$`],
    ['hooks/**', '^hooks/.*$'],
    ['./a?', '^a[^/]$'],
  ])('turns %s into %s', (glob, source) => {
    expect(globToRegExp(glob)).toEqual(new RegExp(source, 'u'))
  })
})

describe('environmentExcludes', () => {
  it('keeps only the non-blank string patterns of the environment', () => {
    const config = {environments: {production: {exclude: ['a.php', '', ' '.repeat(3), 3, null, ' b/ '] as unknown as string[]}}}
    expect(environmentExcludes(config, 'production')).toEqual(['a.php', ' b/ '])
  })

  it('is empty for an unknown environment, no environments, or an exclude that is not a list', () => {
    expect(environmentExcludes({environments: {production: {exclude: ['a']}}}, 'staging')).toEqual([])
    expect(environmentExcludes({}, 'production')).toEqual([])
    expect(environmentExcludes({environments: {production: {exclude: 'a.php' as unknown as string[]}}}, 'production')).toEqual([])
  })
})

describe('matchesAny', () => {
  it('matches only whole paths or parent directories', () => {
    expect(matchesAny([globToRegExp('apps')], ['apps'])).toBe(true)
    expect(matchesAny([globToRegExp('apps/games/app.js')], ['apps', 'games', 'app.js'])).toBe(true)
    expect(matchesAny([globToRegExp('games')], ['apps', 'games'])).toBe(false)
    expect(matchesAny([globToRegExp('apps')], [])).toBe(false)
    expect(matchesAny([], ['apps'])).toBe(false)
  })

  it('matches a file under an excluded directory', () => {
    expect(matchesAny([globToRegExp('apps/games/')], ['apps', 'games', 'dist', 'app.js'])).toBe(true)
    expect(matchesAny([globToRegExp('apps/games')], ['apps', 'catalogue', 'dist', 'app.js'])).toBe(false)
  })
})

describe('exclusions in the listing layer', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lps-exclude-'))
    mkdirSync(join(root, 'hooks', 'feature'), {recursive: true})
    writeFileSync(join(root, 'hooks', 'live.php'), '')
    writeFileSync(join(root, 'hooks', 'games.php'), '')
    writeFileSync(join(root, 'hooks', 'feature', 'page.php'), '')
  })

  afterEach(() => {
    activateExclusions({config: {}, cwd: root, envName: 'production', honors: false})
    rmSync(root, {force: true, recursive: true})
  })

  const activate = (envName: string, honors = true): void => {
    activateExclusions({
      config: {environments: {production: {exclude: ['hooks/games.php', 'hooks/feature']}}},
      cwd: root,
      envName,
      honors,
    })
  }

  it('hides the excluded files of the environment and records them as held back', async () => {
    activate('production')

    expect(await walkFiles(join(root, 'hooks'))).toEqual(['live.php'])
    expect((await readdirTolerant(join(root, 'hooks'))).toSorted((a, b) => a.localeCompare(b))).toEqual(['live.php'])
    expect(heldBackPaths()).toEqual(['hooks/feature', 'hooks/feature/page.php', 'hooks/games.php'])
    expect(isExcluded(join(root, 'hooks', 'feature', 'new.php'))).toBe(true)
  })

  it('matches a nested file of a directory given relative to the cwd', async () => {
    activateExclusions({config: {environments: {production: {exclude: ['hooks/feature/page.php']}}}, cwd: root, envName: 'production', honors: true})

    const walked = await walkFiles(relative(process.cwd(), join(root, 'hooks')))
    expect(walked.toSorted((a, b) => a.localeCompare(b))).toEqual(['games.php', 'live.php'])
  })

  it('lists everything inside withoutExclusions', async () => {
    activate('production')

    expect((await withoutExclusions(async () => walkFiles(join(root, 'hooks')))).toSorted((a, b) => a.localeCompare(b))).toEqual(['feature/page.php', 'games.php', 'live.php'])
  })

  it('leaves other environments, and commands that do not honor it, alone', async () => {
    activate('staging')
    expect(await walkFiles(join(root, 'hooks'))).toHaveLength(3)

    activate('production', false)
    expect(await walkFiles(join(root, 'hooks'))).toHaveLength(3)
    expect(heldBackPaths()).toEqual([])
  })

  it('reports whether a set is active', () => {
    activate('production')
    expect(hasExclusions()).toBe(true)
    activate('staging')
    expect(hasExclusions()).toBe(false)
    activateExclusions({config: {environments: {production: {exclude: ['  ']}}}, cwd: root, envName: 'production', honors: true})
    expect(hasExclusions()).toBe(false)
  })

  it('never excludes the root itself or a path outside it', () => {
    activateExclusions({config: {environments: {production: {exclude: ['**']}}, rootDir: 'hooks'}, cwd: root, envName: 'production', honors: true})

    expect(isExcluded(join(root, 'hooks', 'live.php'))).toBe(true)
    expect(isExcluded(join(root, 'hooks'))).toBe(false)
    expect(isExcluded(root)).toBe(false)
    expect(isExcluded(join(root, 'other.php'))).toBe(false)
    expect(isExcluded(join(root, 'hooks..', 'x.php'))).toBe(false)
  })

  it('excludes a sibling whose name starts with two dots', () => {
    activateExclusions({config: {environments: {production: {exclude: ['**']}}}, cwd: root, envName: 'production', honors: true})

    expect(isExcluded(join(root, '..hidden'))).toBe(true)
  })

  it('filters a listing by its entry names and records what it held back, sorted', () => {
    activate('production')

    const entries = [{n: 'live.php'}, {n: 'games.php'}, {n: 'feature'}]
    expect(withoutExcluded(join(root, 'hooks'), entries, (entry) => entry.n)).toEqual([{n: 'live.php'}])
    expect(heldBackPaths()).toEqual(['hooks/feature', 'hooks/games.php'])
  })

  it('keeps every entry inside withoutExclusions and when nothing is active', async () => {
    const entries = ['live.php', 'games.php']
    activate('production')
    expect(await withoutExclusions(async () => withoutExcluded(join(root, 'hooks'), entries, (entry) => entry))).toBe(entries)
    expect(await withoutExclusions(async () => isExcluded(join(root, 'hooks', 'games.php')))).toBe(false)
    activate('staging')
    expect(withoutExcluded(join(root, 'hooks'), entries, (entry) => entry)).toBe(entries)
    expect(heldBackPaths()).toEqual([])
  })

  it('clears what was held back when another command activates', () => {
    activate('production')
    withoutExcluded(join(root, 'hooks'), ['games.php'], (entry) => entry)
    expect(heldBackPaths()).toEqual(['hooks/games.php'])
    activate('production')
    expect(heldBackPaths()).toEqual([])
  })

  it('stays off for the whole process once disabled', async () => {
    vi.resetModules()
    const fresh = await import('../../../src/adapters/files/exclude.js')
    fresh.activateExclusions({config: {environments: {production: {exclude: ['hooks']}}}, cwd: root, envName: 'production', honors: true})
    expect(fresh.hasExclusions()).toBe(true)

    fresh.disableExclusions()
    expect(fresh.hasExclusions()).toBe(false)
    expect(fresh.isExcluded(join(root, 'hooks', 'live.php'))).toBe(false)

    fresh.activateExclusions({config: {environments: {production: {exclude: ['hooks']}}}, cwd: root, envName: 'production', honors: true})
    expect(fresh.hasExclusions()).toBe(false)
  })

  it('resolves globs against rootDir', async () => {
    activateExclusions({config: {environments: {production: {exclude: ['games.php']}}, rootDir: 'hooks'}, cwd: root, envName: 'production', honors: true})

    expect((await walkFiles(join(root, 'hooks'))).toSorted((a, b) => a.localeCompare(b))).toEqual(['feature/page.php', 'live.php'])
  })
})
