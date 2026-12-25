import type * as fsPromises from 'node:fs/promises'

import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {validateLocal} from '../../src/core/validate-local.js'

// A folder the machine cannot list, whatever the user the tests run as.
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return {
    ...fs,
    async readdir(...args: Parameters<typeof fs.readdir>) {
      if (String(args[0]).endsWith('locked')) throw Object.assign(new Error('EACCES: permission denied'), {code: 'EACCES'})
      return fs.readdir(...args)
    },
  }
})

const EXCLUDE = {environments: {production: {exclude: ['cpt/games.json']}}}
const UNMATCHED = {file: 'loopress.json', message: 'environments.production.exclude: "cpt/games.json" matches no file'}

describe('validateLocal, the files an exclude glob can match', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-validate-files-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const configure = (config: Record<string, unknown>): void => {
    writeFileSync(join(dir, 'loopress.json'), JSON.stringify(config))
  }

  it('stops on a folder it cannot list, instead of calling the glob wrong', async () => {
    mkdirSync(join(dir, 'locked'))
    configure(EXCLUDE)

    await expect(validateLocal(dir)).rejects.toThrow('EACCES')
  })

  it('lists no folder when no environment excludes anything', async () => {
    mkdirSync(join(dir, 'locked'))
    configure({environments: {production: {}}})

    await expect(validateLocal(dir)).resolves.toMatchObject({valid: true, warnings: []})
  })

  it('takes a root folder that is not there yet as empty', async () => {
    configure({...EXCLUDE, rootDir: 'wp'})

    await expect(validateLocal(dir)).resolves.toMatchObject({valid: true, warnings: [UNMATCHED]})
  })

  it('takes no folder for a file, even one with the name of a file', async () => {
    mkdirSync(join(dir, 'cpt', 'games.json'), {recursive: true})
    configure(EXCLUDE)

    await expect(validateLocal(dir)).resolves.toMatchObject({valid: true, warnings: [UNMATCHED]})
  })
})
