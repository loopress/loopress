import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {delimiter, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {findExecutable} from '../../../src/adapters/files/executable.js'

describe.skipIf(process.platform === 'win32')('findExecutable', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'lps-exe-'))
    for (const dir of ['first', 'second']) mkdirSync(join(root, dir))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, {force: true, recursive: true})
  })

  const program = (dir: string, mode: number) => {
    const path = join(root, dir, 'tool')
    writeFileSync(path, '#!/bin/sh\n')
    chmodSync(path, mode)
    return path
  }

  it('returns the first executable match on PATH, as an absolute path', () => {
    program('first', 0o644)
    const second = program('second', 0o755)
    vi.stubEnv('PATH', [join(root, 'first'), join(root, 'second')].join(delimiter))
    expect(findExecutable('tool')).toBe(second)
  })

  it('skips relative PATH entries and finds nothing when the program is not installed', () => {
    program('first', 0o755)
    vi.stubEnv('PATH', ['first', join(root, 'second')].join(delimiter))
    expect(findExecutable('tool')).toBeUndefined()
  })
})
