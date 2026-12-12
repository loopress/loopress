import {mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {readJsonFile, writeJsonFileAtomic} from '../../src/config/json-file.js'
import {readJson} from '../helpers/read-json.js'

describe('json-file', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-json-file-test-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('writeJsonFileAtomic', () => {
    // Windows has no POSIX mode bits (NTFS ACLs protect the user profile instead): Node reports 0o666.
    it.skipIf(process.platform === 'win32')('writes the file with owner-only permissions (0600)', () => {
      const filePath = join(dir, 'auth.json')
      writeJsonFileAtomic(filePath, {token: 'secret'})

      // The permission bits are the mode's last three octal digits.
      const mode = statSync(filePath).mode % 0o1000
      expect(mode).toBe(0o600)
      expect(readJson(filePath)).toEqual({token: 'secret'})
    })
  })

  describe('readJsonFile', () => {
    it('returns null when the file does not exist', () => {
      expect(readJsonFile(join(dir, 'missing.json'))).toBeNull()
    })

    it('returns null when the file contains invalid JSON', () => {
      const filePath = join(dir, 'broken.json')
      writeFileSync(filePath, '{not json')

      expect(readJsonFile(filePath)).toBeNull()
    })

    it('propagates unexpected read errors instead of swallowing them (e.g. EISDIR)', () => {
      const dirPath = join(dir, 'a-directory')
      mkdirSync(dirPath)

      expect(() => readJsonFile(dirPath)).toThrow()
    })
  })
})
