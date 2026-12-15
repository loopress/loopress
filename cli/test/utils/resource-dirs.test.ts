import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {configuredResourceDir, projectUses, resolveResourceDir, RESOURCE_DIR_DEFAULTS} from '../../src/utils/resource-dirs.js'

describe('resolveResourceDir', () => {
  it('prefers an explicit override, as given', () => {
    expect(resolveResourceDir('snippets', {rootDir: 'site', snippetDir: 'code'}, './elsewhere')).toBe('./elsewhere')
  })

  it('still reads the deprecated snippetsDir when snippetDir is absent', () => {
    expect(resolveResourceDir('snippets', {rootDir: 'site', snippetsDir: 'old'})).toBe(join('site', 'old'))
    expect(resolveResourceDir('snippets', {rootDir: 'site', snippetDir: 'new', snippetsDir: 'old'})).toBe(join('site', 'new'))
  })

  it('uses the loopress.json <kind>Dir setting under rootDir', () => {
    expect(resolveResourceDir('form', {formDir: 'my-forms', rootDir: 'site'})).toBe(join('site', 'my-forms'))
  })

  it('falls back to the default directory under rootDir', () => {
    expect(resolveResourceDir('themeStyles', {rootDir: 'site'})).toBe(join('site', 'theme'))
  })

  it('treats a missing rootDir as the current directory', () => {
    expect(resolveResourceDir('menu', {})).toBe('menus')
  })

  it.each([
    ['acf', 'acfDir'],
    ['apps', 'appDir'],
    ['form', 'formDir'],
    ['hooks', 'hookDir'],
    ['menu', 'menuDir'],
    ['options', 'optionDir'],
    ['page', 'pageDir'],
    ['part', 'partDir'],
    ['pattern', 'patternDir'],
    ['role', 'roleDir'],
    ['route', 'routeDir'],
<<<<<<< Updated upstream
    ['snippets', 'snippetDir'],
=======
    ['snippets', 'snippetsDir'],
>>>>>>> Stashed changes
    ['template', 'templateDir'],
    ['themeStyles', 'themeStyleDir'],
  ] as const)('reads %s from loopress.json "%s"', (kind, key) => {
    expect(resolveResourceDir(kind, {[key]: 'custom', rootDir: 'r'})).toBe(join('r', 'custom'))
  })

  it('has the documented defaults', () => {
    expect(RESOURCE_DIR_DEFAULTS).toEqual({
      acf: 'acf',
      apps: 'apps',
      block: 'blocks',
      blockCss: 'theme/blocks',
      cpt: 'cpt',
      css: 'theme/css',
      form: 'forms',
      hooks: 'hooks',
      menu: 'menus',
      meta: 'meta',
      options: 'options',
      page: 'pages',
      part: 'theme/parts',
      pattern: 'patterns',
      role: 'roles',
      route: 'routes',
      snippets: 'snippets',
      taxonomy: 'taxonomies',
      template: 'theme/templates',
      themeStyles: 'theme',
    })
  })
})

describe('projectUses', () => {
  it('is false for a missing or empty directory, true once it holds a file', () => {
    const root = mkdtempSync(join(tmpdir(), 'lps-uses-'))
    expect(projectUses('route', {rootDir: root})).toBe(false)
    mkdirSync(join(root, 'routes'))
    expect(projectUses('route', {rootDir: root})).toBe(false)
    writeFileSync(join(root, 'routes', 'a.php'), '')
    expect(projectUses('route', {rootDir: root})).toBe(true)
  })
})

describe('REST route directory, renamed from api', () => {
  it('defaults to routes/', () => {
    const root = mkdtempSync(join(tmpdir(), 'lps-route-'))
    expect(resolveResourceDir('route', {rootDir: root})).toBe(join(root, 'routes'))
  })

  it('reads the old apiDir when routeDir is absent, and routeDir wins', () => {
    expect(resolveResourceDir('route', {apiDir: 'legacy', rootDir: 'r'})).toBe(join('r', 'legacy'))
    expect(resolveResourceDir('route', {apiDir: 'legacy', rootDir: 'r', routeDir: 'new'})).toBe(join('r', 'new'))
  })

  it('falls back to an existing api/ directory when routes/ does not exist', () => {
    const root = mkdtempSync(join(tmpdir(), 'lps-route-'))
    mkdirSync(join(root, 'api'))
    expect(resolveResourceDir('route', {rootDir: root})).toBe(join(root, 'api'))
    mkdirSync(join(root, 'routes'))
    expect(resolveResourceDir('route', {rootDir: root})).toBe(join(root, 'routes'))
<<<<<<< Updated upstream
  })
})

describe('resource dirs, snippetsDir and unreadable directories', () => {
  it('reads snippetsDir for snippets only', () => {
    expect(configuredResourceDir('page', {snippetsDir: 'old'})).toBeUndefined()
    expect(resolveResourceDir('page', {rootDir: 'site', snippetsDir: 'old'})).toBe(join('site', RESOURCE_DIR_DEFAULTS.page))
  })

  it('is false when the directory is a file', () => {
    const root = mkdtempSync(join(tmpdir(), 'lps-uses-file-'))
    try {
      writeFileSync(join(root, 'pages'), 'not a folder')
      expect(projectUses('page', {rootDir: root})).toBe(false)
    } finally {
      rmSync(root, {force: true, recursive: true})
    }
=======
>>>>>>> Stashed changes
  })
})
