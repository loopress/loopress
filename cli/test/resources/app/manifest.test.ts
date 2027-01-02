import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {
  buildFileList,
  computeBuildId,
  deriveEntry,
  diffFiles,
  isCommitted,
  loadAppManifest,
  parseAppConfig,
} from '../../../src/resources/app/manifest.js'

describe('app-manifest', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-app-manifest-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('buildFileList', () => {
    it('hashes every file, sorted, with forward-slash paths', async () => {
      mkdirSync(join(dir, 'assets'), {recursive: true})
      writeFileSync(join(dir, 'index.html'), '<!doctype html>')
      writeFileSync(join(dir, 'assets', 'a.js'), 'console.log(1)')

      const files = await buildFileList(dir)

      expect(files.map((f) => f.path)).toEqual(['assets/a.js', 'index.html'])
      expect(files[0]?.sha256).toHaveLength(64)
      expect(files[1]?.size).toBe('<!doctype html>'.length)
    })

    it('rejects a file whose extension the server would not serve', async () => {
      writeFileSync(join(dir, 'shell.php'), '<?php')

      await expect(buildFileList(dir)).rejects.toThrow('not an allowed static asset')
    })

    it('returns an empty list for a missing directory', async () => {
      expect(await buildFileList(join(dir, 'nope'))).toEqual([])
    })

    it('propagates a non-ENOENT error instead of treating it as "missing"', async () => {
      writeFileSync(join(dir, 'not-a-dir'), 'x') // a file, not a directory: ENOTDIR

      await expect(buildFileList(join(dir, 'not-a-dir'))).rejects.toThrow()
    })

    it('accepts extensions case-insensitively', async () => {
      writeFileSync(join(dir, 'a.JS'), 'x')

      const files = await buildFileList(dir)

      expect(files.map((f) => f.path)).toEqual(['a.JS'])
    })
  })

  describe('computeBuildId', () => {
    it('is stable for the same content and order-independent', () => {
      const first = {path: 'a.js', sha256: 'x'.repeat(64), size: 1}
      const second = {path: 'b.js', sha256: 'y'.repeat(64), size: 2}
      const a = [first, second]
      const reordered = [second, first]

      expect(computeBuildId(a)).toBe(computeBuildId(reordered))
      expect(computeBuildId(a)).toHaveLength(12)
    })

    it('changes when a file hash changes', () => {
      const before = [{path: 'a.js', sha256: 'x'.repeat(64), size: 1}]
      const after = [{path: 'a.js', sha256: 'z'.repeat(64), size: 1}]

      expect(computeBuildId(before)).not.toBe(computeBuildId(after))
    })
  })

  describe('deriveEntry', () => {
    it('reads module scripts and stylesheet links, normalising the URL', () => {
      const html = [
        '<!doctype html><html><head>',
        '<link rel="stylesheet" href="/assets/index-abc.css">',
        '<link rel="modulepreload" href="/assets/vendor-x.js">',
        '</head><body>',
        '<script type="module" crossorigin src="/assets/index-def.js"></script>',
        '<script src="/legacy.js"></script>',
        '</body></html>',
      ].join('')

      expect(deriveEntry(html)).toEqual({
        scripts: ['assets/index-def.js'],
        styles: ['assets/index-abc.css'],
      })
    })

    it('strips an absolute origin and a ./ prefix', () => {
      const html =
        '<script type="module" src="https://cdn.example.com/assets/a.js"></script>' +
        '<link rel="stylesheet" href="./assets/b.css">'

      expect(deriveEntry(html)).toEqual({scripts: ['assets/a.js'], styles: ['assets/b.css']})
    })

    it('ignores a module script or stylesheet link with no src/href, and collects more than one of each', () => {
      const html =
        '<script type="module"></script>' +
        '<script type="module" src="/assets/a.js"></script>' +
        '<script type="module" src="/assets/b.js"></script>' +
        '<link rel="stylesheet">' +
        '<link rel="stylesheet" href="/assets/a.css">' +
        '<link rel="stylesheet" href="/assets/b.css">'

      expect(deriveEntry(html)).toEqual({
        scripts: ['assets/a.js', 'assets/b.js'],
        styles: ['assets/a.css', 'assets/b.css'],
      })
    })
  })

  describe('diffFiles', () => {
    it('returns new and changed files, ignoring unchanged ones', () => {
      const local = [
        {path: 'a.js', sha256: 'aaa', size: 1},
        {path: 'b.js', sha256: 'NEW', size: 1},
        {path: 'c.js', sha256: 'ccc', size: 1},
      ]
      const remote = [
        {path: 'a.js', sha256: 'aaa', size: 1},
        {path: 'b.js', sha256: 'old', size: 1},
      ]

      expect(diffFiles(local, remote).map((f) => f.path)).toEqual(['b.js', 'c.js'])
    })
  })

  describe('parseAppConfig', () => {
    it('rejects invalid JSON', () => {
      expect(() => parseAppConfig('{not json', dir)).toThrow('not valid JSON')
    })

    it('rejects an unsupported routing mode', () => {
      expect(() => parseAppConfig(JSON.stringify({routing: 'history'}), dir)).toThrow('not supported')
    })

    it('accepts routing "hash" and leaves it undefined when absent', () => {
      expect(parseAppConfig(JSON.stringify({routing: 'hash'}), dir).routing).toBe('hash')
      expect(parseAppConfig('{}', dir).routing).toBeUndefined()
    })

    it('rejects a name that is not a string', () => {
      expect(() => parseAppConfig(JSON.stringify({name: 123}), dir)).toThrow('name must be a string')
    })

    it('accepts a supported crossOrigin and rejects anything else', () => {
      expect(parseAppConfig(JSON.stringify({crossOrigin: 'same-origin'}), dir).crossOrigin).toBe('same-origin')
      expect(() => parseAppConfig(JSON.stringify({crossOrigin: 'cross-origin'}), dir)).toThrow('not supported')
    })

    it('rejects a JSON scalar or null, not just non-JSON', () => {
      expect(() => parseAppConfig('"nope"', dir)).toThrow('must be a JSON object')
      expect(() => parseAppConfig('null', dir)).toThrow('must be a JSON object')
    })
  })

  describe('loadAppManifest', () => {
    function scaffold(config: Record<string, unknown>, indexHtml: string): void {
      writeFileSync(join(dir, 'loopress.app.json'), JSON.stringify(config))
      mkdirSync(join(dir, 'dist', 'assets'), {recursive: true})
      writeFileSync(join(dir, 'dist', 'index.html'), indexHtml)
      writeFileSync(join(dir, 'dist', 'assets', 'index-abc.js'), 'app')
      writeFileSync(join(dir, 'dist', 'assets', 'index-abc.css'), 'body{}')
    }

    it('assembles a manifest with derived entry, build id and default mount selector', async () => {
      scaffold(
        {},
        '<link rel="stylesheet" href="/assets/index-abc.css">' +
          '<script type="module" src="/assets/index-abc.js"></script>',
      )

      const {manifest} = await loadAppManifest(dir, 'search')

      expect(manifest.name).toBe('search')
      expect(manifest.mountSelector).toBe('#loopress-app-search')
      expect(manifest.routing).toBe('hash')
      expect(manifest.entry).toEqual({scripts: ['assets/index-abc.js'], styles: ['assets/index-abc.css']})
      expect(manifest.buildId).toHaveLength(12)
      expect(manifest.files.map((f) => f.path).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'assets/index-abc.css',
        'assets/index-abc.js',
        'index.html',
      ])
    })

    it('names every entry file missing from the build output', async () => {
      scaffold({}, '<script type="module" src="/assets/missing.js"></script><link rel="stylesheet" href="/assets/gone.css">')

      await expect(loadAppManifest(dir, 'search')).rejects.toThrow('Entry references files not in the build output: assets/missing.js, assets/gone.css')
    })

    it('fails when the entry references a file not in the build output', async () => {
      scaffold({}, '<script type="module" src="/assets/missing.js"></script>')

      await expect(loadAppManifest(dir, 'search')).rejects.toThrow('not in the build output')
    })

    it.each([
      {name: 'Bad_Name', title: 'an invalid app name from the config'},
      {name: '-bad', title: 'a name with a leading or trailing hyphen'},
      // The pattern must match the whole name, not just a valid prefix.
      {name: 'good-name!', title: 'a name with a valid prefix but an invalid trailing character'},
    ])('rejects $title', async ({name}) => {
      scaffold({name}, '<script type="module" src="/assets/index-abc.js"></script>')

      await expect(loadAppManifest(dir, 'search')).rejects.toThrow('Invalid app name')
    })

    it('accepts a single-character name', async () => {
      scaffold({name: 'a'}, '<script type="module" src="/assets/index-abc.js"></script>')
      const {manifest} = await loadAppManifest(dir, 'search')
      expect(manifest.name).toBe('a')
    })

    it('prefers the config name over the directory name', async () => {
      scaffold({name: 'custom-name'}, '<script type="module" src="/assets/index-abc.js"></script>')

      const {manifest} = await loadAppManifest(dir, 'different-dir-name')

      expect(manifest.name).toBe('custom-name')
      expect(manifest.mountSelector).toBe('#loopress-app-custom-name')
    })

    it('honours a custom mountSelector from the config', async () => {
      scaffold({mountSelector: '#custom'}, '<script type="module" src="/assets/index-abc.js"></script>')

      const {manifest} = await loadAppManifest(dir, 'search')

      expect(manifest.mountSelector).toBe('#custom')
    })

    it('carries crossOrigin into the manifest only when the config sets it', async () => {
      scaffold({crossOrigin: 'same-site'}, '<script type="module" src="/assets/index-abc.js"></script>')
      expect((await loadAppManifest(dir, 'search')).manifest.crossOrigin).toBe('same-site')

      scaffold({}, '<script type="module" src="/assets/index-abc.js"></script>')
      expect((await loadAppManifest(dir, 'search')).manifest).not.toHaveProperty('crossOrigin')
    })

    it('honours a custom assetsDir from the config instead of "dist"', async () => {
      writeFileSync(join(dir, 'loopress.app.json'), JSON.stringify({assetsDir: 'build'}))
      mkdirSync(join(dir, 'build'), {recursive: true})
      writeFileSync(join(dir, 'build', 'index.html'), '<script type="module" src="/index-abc.js"></script>')
      writeFileSync(join(dir, 'build', 'index-abc.js'), 'app')

      const {distDir, manifest} = await loadAppManifest(dir, 'search')

      expect(distDir).toBe(join(dir, 'build'))
      expect(manifest.files.map((f) => f.path)).toContain('index-abc.js')
    })

    it('uses an explicit entry from the config instead of deriving it from index.html', async () => {
      writeFileSync(join(dir, 'loopress.app.json'), JSON.stringify({entry: {scripts: ['app.js'], styles: []}}))
      mkdirSync(join(dir, 'dist'), {recursive: true})
      writeFileSync(join(dir, 'dist', 'app.js'), 'app') // no index.html at all

      const {manifest} = await loadAppManifest(dir, 'search')

      expect(manifest.entry).toEqual({scripts: ['app.js'], styles: []})
    })

    it('fails when there is no index.html and no explicit entry in the config', async () => {
      writeFileSync(join(dir, 'loopress.app.json'), '{}')
      mkdirSync(join(dir, 'dist'), {recursive: true})
      writeFileSync(join(dir, 'dist', 'app.js'), 'app')

      await expect(loadAppManifest(dir, 'search')).rejects.toThrow('has no index.html')
    })

    it('fails when the dist directory has no files at all', async () => {
      writeFileSync(join(dir, 'loopress.app.json'), '{}')
      mkdirSync(join(dir, 'dist'), {recursive: true})

      await expect(loadAppManifest(dir, 'search')).rejects.toThrow('No files in')
    })

    it('fails when the derived entry has no module script', async () => {
      scaffold({}, '<link rel="stylesheet" href="/assets/index-abc.css">')

      await expect(loadAppManifest(dir, 'search')).rejects.toThrow('No <script type="module"> entry found')
    })
  })
})

describe('app manifest edge cases', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-app-manifest-edge-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('names the refused file and its extension, or says it has none', async () => {
    writeFileSync(join(dir, 'LICENSE'), 'MIT')
    await expect(buildFileList(dir)).rejects.toThrow(
      'LICENSE: extension (none) is not an allowed static asset. Remove it from the build output or the bundle.',
    )
    rmSync(join(dir, 'LICENSE'))
    writeFileSync(join(dir, 'tool.exe'), '')
    await expect(buildFileList(dir)).rejects.toThrow('tool.exe: extension .exe is not an allowed static asset.')
  })

  it('normalizes entry URLs: trimmed, origin and protocol-relative host stripped, a nested path kept', () => {
    const html =
      '<script type="module" src=" /a.js "></script>' +
      '<script type="module" src="//cdn.example.com/b.js"></script>' +
      '<script type="module" src="dir//x/c.js"></script>' +
      '<link rel="stylesheet" href="dir/d.css">'
    expect(deriveEntry(html)).toEqual({scripts: ['a.js', 'b.js', 'dir//x/c.js'], styles: ['dir/d.css']})
  })

  it('lists the supported crossOrigin policies in the refusal', () => {
    expect(() => parseAppConfig(JSON.stringify({crossOrigin: 'cross-origin'}), dir)).toThrow(
      `${join(dir, 'loopress.app.json')}: crossOrigin "cross-origin" is not supported, use "same-origin" or "same-site"`,
    )
  })
})


describe('isCommitted', () => {
  const files = [{path: 'assets/app.js', sha256: 'a'.repeat(64), size: 3}]
  const local = {buildId: 'b1', entry: {scripts: ['assets/app.js'], styles: []}, files, mountSelector: '#app', name: 'search', routing: 'hash' as const}

  it('ignores the key order of the entry the site returns', () => {
    expect(isCommitted(local, {...local, crossOrigin: null, intact: true, entry: {styles: [], scripts: ['assets/app.js']}})).toBe(true)
  })

  it('is false when the site says its files changed on disk or the policy was not applied', () => {
    expect(isCommitted(local, {...local, intact: false})).toBe(false)
    expect(isCommitted(local, {...local})).toBe(false)
    expect(isCommitted({...local, crossOrigin: 'same-origin'}, {...local, crossOrigin: 'same-origin', crossOriginApplied: false})).toBe(false)
    expect(isCommitted(local, {...local, crossOriginApplied: true, intact: true})).toBe(true)
  })

  it('is false for a requested policy an older site does not confirm', () => {
    const asked = {...local, crossOrigin: 'same-origin' as const}
    expect(isCommitted(asked, {...asked})).toBe(false)
    expect(isCommitted(asked, {...asked, crossOriginApplied: true, intact: true})).toBe(true)
  })

  it('is false when a file differs or the site has none', () => {
    expect(isCommitted(local, {...local, files: [{path: 'assets/app.js', sha256: 'b'.repeat(64), size: 3}]})).toBe(false)
    expect(isCommitted(local, undefined)).toBe(false)
  })
})
