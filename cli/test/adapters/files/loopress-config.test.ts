import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import type {LoopressProjectConfiguration} from '../../../src/types/project-config.generated.js'

import {ensureLfGitattributes, readLocalConfig, writeLocalConfig} from '../../../src/adapters/files/loopress-config.js'

// readLocalConfig / writeLocalConfig resolve against process.cwd(), so we
// mock it for each test instead of process.chdir(), which worker threads disallow.
describe('loopress-config', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'lps-config-test-'))
    vi.spyOn(process, 'cwd').mockReturnValue(tmpDir)
  })

  afterEach(() => {
    rmSync(tmpDir, {force: true, recursive: true})
  })

  describe('readLocalConfig', () => {
    it('returns an empty object when loopress.json does not exist', async () => {
      const config = await readLocalConfig()
      expect(config).toEqual({})
    })

    it('throws instead of silently returning {} when loopress.json is invalid JSON', async () => {
      writeFileSync(join(tmpDir, 'loopress.json'), '{not json')

      await expect(readLocalConfig()).rejects.toThrow('loopress.json is not valid JSON')
    })

    it('throws when loopress.json is an array, not an object', async () => {
      writeFileSync(join(tmpDir, 'loopress.json'), '[]')

      await expect(readLocalConfig()).rejects.toThrow('loopress.json must be a JSON object')
    })
  })

  describe('writeLocalConfig / readLocalConfig roundtrip', () => {
    it('persists and reads back a full config', async () => {
      await writeLocalConfig({
        plugins: {woocommerce: '8.9.1', wpcode: '2.1.0'},
        rootDir: './src',
        snippetDir: './snippets',
      })

      const config = await readLocalConfig()
      expect(config.plugins).toEqual({woocommerce: '8.9.1', wpcode: '2.1.0'})
      expect(config.rootDir).toBe('./src')
      expect(config.snippetDir).toBe('./snippets')
    })

    it('persists a config with no plugins key', async () => {
      await writeLocalConfig({rootDir: '.', snippetDir: './snips'})
      const config = await readLocalConfig()
      expect(config.plugins).toBeUndefined()
      expect(config.rootDir).toBe('.')
    })

    it('overwrites an existing config file', async () => {
      await writeLocalConfig({plugins: {woocommerce: '8.9.1'}})
      await writeLocalConfig({plugins: {woocommerce: '9.0.0', acf: '6.3.2'}})

      const config = await readLocalConfig()
      expect(config.plugins).toEqual({woocommerce: '9.0.0', acf: '6.3.2'})
    })

    it('writes valid JSON', async () => {
      await writeLocalConfig({plugins: {hello: '1.0.0'}})

      const {readFile} = await import('node:fs/promises')
      const content = await readFile(join(tmpDir, 'loopress.json'), 'utf8')
      const parsed: LoopressProjectConfiguration = JSON.parse(content)
      expect(parsed.plugins).toEqual({hello: '1.0.0'})
    })
  })

  describe('ensureLfGitattributes', () => {
    const read = () => readFileSync(join(tmpDir, '.gitattributes'), 'utf8')

    it('creates .gitattributes with the LF rule', async () => {
      expect(await ensureLfGitattributes()).toBe(true)
      expect(read()).toBe('* text=auto eol=lf\n')
    })

    it('puts the rule before existing rules, so a later exception like *.bat eol=crlf still wins', async () => {
      writeFileSync(join(tmpDir, '.gitattributes'), '*.bat text eol=crlf')

      expect(await ensureLfGitattributes()).toBe(true)
      expect(read()).toBe('* text=auto eol=lf\n*.bat text eol=crlf')
    })

    it('leaves the file alone when the rule is already there (re-running init)', async () => {
      writeFileSync(join(tmpDir, '.gitattributes'), '*.png binary\r\n* text=auto eol=lf\r\n')

      expect(await ensureLfGitattributes()).toBe(false)
      expect(read()).toBe('*.png binary\r\n* text=auto eol=lf\r\n')
    })

    it('finds the rule on any line of an LF file, indented or not', async () => {
      writeFileSync(join(tmpDir, '.gitattributes'), '*.png binary\n  * text=auto eol=lf  \n')

      expect(await ensureLfGitattributes()).toBe(false)
    })
  })
})

describe('writeLocalConfig output', () => {
  it('writes 2-space JSON with a trailing newline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-config-exact-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      await writeLocalConfig({plugins: {hello: '1.0.0'}})
      expect(readFileSync(join(dir, 'loopress.json'), 'utf8')).toBe('{\n  "plugins": {\n    "hello": "1.0.0"\n  }\n}\n')
    } finally {
      rmSync(dir, {force: true, recursive: true})
    }
  })
})
