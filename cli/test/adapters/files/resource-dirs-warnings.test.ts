import {mkdirSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it, vi} from 'vitest'

import {configuredResourceDir, resolveRouteDir} from '../../../src/adapters/files/resource-dirs.js'

// Its own file: the warnings are once per process, and vitest gives each test file a fresh module.
describe('resource dirs deprecation warnings', () => {
  it('warns once per deprecated key, then reads it silently, and says nothing without one', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const root = mkdtempSync(join(tmpdir(), 'lps-api-dir-'))
    mkdirSync(join(root, 'api'))
    try {
      expect(configuredResourceDir('snippet', {})).toBeUndefined()
      expect(stderr).not.toHaveBeenCalled()
      expect(configuredResourceDir('snippet', {snippetsDir: 'old'})).toBe('old')
      expect(configuredResourceDir('snippet', {snippetsDir: 'old'})).toBe('old')
      expect(resolveRouteDir({apiDir: 'legacy'}, '.')).toBe('legacy')
      expect(resolveRouteDir({apiDir: 'legacy'}, '.')).toBe('legacy')
      expect(resolveRouteDir({}, '.', root)).toBe('api')
      expect(resolveRouteDir({}, '.', root)).toBe('api')
      expect(stderr.mock.calls.map(([message]) => message)).toEqual([
        'Warning: "snippetsDir" in loopress.json is now "snippetDir", rename it. "snippetsDir" is still read for now.\n',
        'Warning: "apiDir" in loopress.json is now "routeDir", rename it. "apiDir" is still read for now.\n',
        'Warning: the default REST route directory is now "routes/", rename "api/". "api/" is still read for now.\n',
      ])
    } finally {
      rmSync(root, {force: true, recursive: true})
    }
  })
})
