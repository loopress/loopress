import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {
  assertNoWpackagist,
  droppedLibraries,
  librariesIntent,
  readComposerJson,
  readComposerLock,
  requireToInstall,
  toIntent,
  withoutWpackagist,
  wpackagistProblem,
} from '../../../src/resources/dependencies/composer.js'

describe('composer utils', () => {
  describe('readComposerJson', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-composer-test-'))
      vi.spyOn(process, 'cwd').mockReturnValue(dir)
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    it('reads composer.json from the current directory', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'wpackagist-plugin/akismet': '^5.3'}}))

      const result = await readComposerJson()

      expect(result).toEqual({require: {'wpackagist-plugin/akismet': '^5.3'}})
    })

    it('returns null when there is no composer.json', async () => {
      expect(await readComposerJson()).toBeNull()
    })

    it('returns null when composer.json is invalid JSON', async () => {
      writeFileSync(join(dir, 'composer.json'), '{not json')

      expect(await readComposerJson()).toBeNull()
    })
  })

  describe('readComposerLock', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-composer-lock-test-'))
      vi.spyOn(process, 'cwd').mockReturnValue(dir)
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    it('returns composer.lock verbatim from the current directory', async () => {
      writeFileSync(join(dir, 'composer.lock'), '{"packages": []}\n')

      expect(await readComposerLock()).toBe('{"packages": []}\n')
    })

    it('returns null when there is no composer.lock', async () => {
      expect(await readComposerLock()).toBeNull()
    })

    it('returns null when composer.lock cannot be read', async () => {
      mkdirSync(join(dir, 'composer.lock'))

      expect(await readComposerLock()).toBeNull()
    })
  })

  describe('toIntent', () => {
    it('splits plugins, themes and libraries, leaving composer/installers out', () => {
      expect(
        toIntent({
          'composer/installers': '^2.0',
          'monolog/monolog': '^3.0',
          'wpackagist-plugin/akismet': '5.3',
          'wpackagist-theme/astra': '^4.0',
        }),
      ).toEqual({libraries: {'monolog/monolog': '^3.0'}, plugins: {akismet: '5.3'}, themes: {astra: '^4.0'}})
    })
  })

  describe('librariesIntent', () => {
    it('sends the libraries only, composer/installers left out, no plugins or themes section', () => {
      expect(librariesIntent({'composer/installers': '^2.0', 'monolog/monolog': '^3.0'})).toEqual({libraries: {'monolog/monolog': '^3.0'}})
    })
  })

  describe('requireToInstall', () => {
    const composerJson = {
      require: {'monolog/monolog': '^3.0'},
      'require-dev': {'phpunit/phpunit': '^11.0'},
    }

    it('installs require-dev only when asked', () => {
      expect(requireToInstall(composerJson, false)).toEqual({dev: {}, require: composerJson.require})
      expect(requireToInstall(composerJson, true)).toEqual({dev: composerJson['require-dev'], require: composerJson.require})
    })
  })

  describe('droppedLibraries', () => {
    const site = JSON.stringify({require: {'a/a': '1', 'composer/installers': '2', 'wpackagist-plugin/p': '*'}, 'require-dev': {'b/b': '1'}})

    it('lists the site libraries the local file no longer declares', () => {
      expect(droppedLibraries(site, {require: {}}, false)).toEqual(['a/a'])
      expect(droppedLibraries(site, {require: {}}, true)).toEqual(['a/a', 'b/b'])
      expect(droppedLibraries(site, {require: {'a/a': '1'}}, false)).toEqual([])
    })

    it('is empty when the site file cannot be read', () => {
      expect(droppedLibraries('not json', {require: {}}, false)).toEqual([])
    })
  })

  describe('wpackagistProblem', () => {
    it('is undefined for a composer.json of libraries', () => {
      expect(wpackagistProblem({require: {php: '>=8.1', 'monolog/monolog': '^3.0'}})).toBeUndefined()
    })

    it('gives the block to paste in loopress.json: slug, version, active', () => {
      const problem = wpackagistProblem({
        require: {'wpackagist-plugin/akismet': '5.3', 'wpackagist-plugin/wordpress-seo': '^22.0', 'wpackagist-theme/astra': '4.0'},
        'require-dev': {'wpackagist-plugin/query-monitor': '*'},
      })

      expect(problem).toContain('wpackagist-plugin/akismet, wpackagist-plugin/wordpress-seo, wpackagist-theme/astra, wpackagist-plugin/query-monitor')
      expect(problem).toContain(
        '  "plugins": {\n' +
          '    "akismet": {"version": "5.3", "active": true},\n' +
          '    "wordpress-seo": {"version": "latest", "active": true},\n' +
          '    "query-monitor": {"version": "latest", "active": true}\n' +
          '  },\n' +
          '  "themes": {\n' +
          '    "astra": "4.0"\n' +
          '  }',
      )
    })
  })

  describe('assertNoWpackagist', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-composer-wpackagist-test-'))
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    it('passes with no composer.json or a clean one', async () => {
      await expect(assertNoWpackagist(join(dir, 'composer.json'))).resolves.toBeUndefined()
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'monolog/monolog': '^3.0'}}))
      await expect(assertNoWpackagist(join(dir, 'composer.json'))).resolves.toBeUndefined()
    })

    it('throws with the block to paste when a plugin is declared', async () => {
      writeFileSync(join(dir, 'composer.json'), JSON.stringify({require: {'wpackagist-plugin/akismet': '5.3'}}))
      await expect(assertNoWpackagist(join(dir, 'composer.json'))).rejects.toThrow('"akismet": {"version": "5.3", "active": true}')
    })
  })

  describe('withoutWpackagist', () => {
    it('drops the wpackagist entries of require and require-dev, keeps the rest and the indentation', () => {
      const raw =
        JSON.stringify(
          {
            name: 'acme/site',
            require: {'monolog/monolog': '^3.0', 'wpackagist-plugin/akismet': '5.3'},
            'require-dev': {'wpackagist-theme/astra': '4.0'},
          },
          null,
          2,
        ) + '\n'

      expect(JSON.parse(withoutWpackagist(raw))).toEqual({name: 'acme/site', require: {'monolog/monolog': '^3.0'}, 'require-dev': {}})
      expect(withoutWpackagist(raw).startsWith('{\n  "name"')).toBe(true)
    })

    it('returns the text untouched when there is nothing to drop', () => {
      const raw = '{"name": "demo/site", "require": {"monolog/monolog": "^3.0"}}'
      expect(withoutWpackagist(raw)).toBe(raw)
    })

    it('keeps a library whose name only starts with wpackagist-', () => {
      const raw = '{"require": {"wpackagist-tools/client": "^1.0", "wpackagist-plugin/akismet": "5.3"}}'
      expect((JSON.parse(withoutWpackagist(raw)) as {require: Record<string, string>}).require).toEqual({'wpackagist-tools/client': '^1.0'})
    })
  })
})

describe('composer utils, exact edges', () => {
  it('lists every schema issue when composer.json has the wrong shape', () => {
    expect(() => withoutWpackagist('{"require": 1, "require-dev": {"a/b": 1}}')).toThrow(
      new Error('Invalid composer.json: "require" must be an object, "require-dev" must map each package to a version constraint'),
    )
    expect(() => withoutWpackagist('[]')).toThrow(new Error('Invalid composer.json: expected a JSON object'))
  })

  it('writes 4 spaces for a one-line file and keeps the missing trailing newline', () => {
    const raw = '{"require": {"wpackagist-plugin/akismet": "5.3", "monolog/monolog": "^3.0"}}'
    expect(withoutWpackagist(raw)).toBe('{\n    "require": {\n        "monolog/monolog": "^3.0"\n    }\n}')
  })

  it('copies tab indentation and keeps the trailing newline', () => {
    const raw = '{\n\t"require-dev": {\n\t\t"phpunit/phpunit": "^11.0",\n\t\t"wpackagist-theme/astra": "4.0"\n\t}\n}\n'
    expect(withoutWpackagist(raw)).toBe('{\n\t"require-dev": {\n\t\t"phpunit/phpunit": "^11.0"\n\t}\n}\n')
  })

  it('returns a clean require-dev only file untouched', () => {
    const raw = '{"require-dev": {"phpunit/phpunit": "^11.0"}}'
    expect(withoutWpackagist(raw)).toBe(raw)
  })

  it('gives the whole message, with no themes block when only plugins are declared', () => {
    expect(wpackagistProblem({require: {'wpackagist-plugin/akismet': '5.3'}})).toBe(
      'composer.json declares WordPress.org plugins or themes (wpackagist-plugin/akismet). ' +
        'Those belong in loopress.json, composer.json is for PHP libraries only. Remove them from composer.json and add this to loopress.json:\n' +
        '  "plugins": {\n    "akismet": {"version": "5.3", "active": true}\n  }',
    )
    expect(wpackagistProblem({require: {'wpackagist-theme/astra': '^4.0'}})).toMatch(/loopress\.json:\n {2}"themes": \{\n {4}"astra": "latest"\n {2}\}$/u)
  })

  it('keeps the parse error as the cause of an invalid composer.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-composer-cause-test-'))
    try {
      writeFileSync(join(dir, 'composer.json'), '{not json')
      const error = await assertNoWpackagist(join(dir, 'composer.json')).catch((error_: unknown) => error_)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toMatch(/^Invalid composer\.json: /u)
      expect((error as Error).cause).toBeInstanceOf(SyntaxError)
      writeFileSync(join(dir, 'composer.json'), '{"require": 1}')
      await expect(assertNoWpackagist(join(dir, 'composer.json'))).rejects.toThrow(new Error('Invalid composer.json: "require" must be an object'))
    } finally {
      rmSync(dir, {force: true, recursive: true})
    }
  })
})
