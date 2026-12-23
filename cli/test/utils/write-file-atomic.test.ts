import {linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {writeFileAtomic} from '../../src/utils/write-file-atomic.js'

describe('writeFileAtomic', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-atomic-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('replaces the file by a rename, never rewriting it in place', async () => {
    const path = join(dir, 'form.json')
    writeFileSync(path, 'old')
    // A second name on the same data: an in-place write would change it too.
    linkSync(path, join(dir, 'witness'))

    await writeFileAtomic(path, 'new')

    expect(readFileSync(path, 'utf8')).toBe('new')
    expect(readFileSync(join(dir, 'witness'), 'utf8')).toBe('old')
    expect(readdirSync(dir)).toHaveLength(2)
  })
})
