import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {jsonFileContent} from '../../../src/adapters/files/write-json-file.js'

describe('jsonFileContent', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-write-json-'))
    file = join(dir, 'group_a.json')
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const before = {fields: [{label: 'A'}], title: 'Before'}
  const after = {...before, title: 'After'}

  it.each([
    ['tabs', '\t'],
    ['four spaces', ' '.repeat(4)],
    ['two spaces', '  '],
  ])('keeps the indentation of a changed file (%s)', async (_name, indent) => {
    writeFileSync(file, JSON.stringify(before, null, indent) + '\n')

    expect(await jsonFileContent(file, after)).toBe(JSON.stringify(after, null, indent) + '\n')
  })

  it('reads the indentation of a file with Windows line endings', async () => {
    writeFileSync(file, JSON.stringify(before, null, '\t').replaceAll('\n', '\r\n'))

    expect(await jsonFileContent(file, after)).toBe(JSON.stringify(after, null, '\t') + '\n')
  })

  it('indents a new file, or one written on one line, with two spaces', async () => {
    const expected = JSON.stringify(after, null, 2) + '\n'
    expect(await jsonFileContent(file, after)).toBe(expected)

    writeFileSync(file, JSON.stringify(before))
    expect(await jsonFileContent(file, after)).toBe(expected)
  })
})
