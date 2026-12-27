import {Buffer} from 'node:buffer'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {validateSnippets} from '../../../src/resources/snippet/validate.js'

describe('validateSnippets', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-validate-snippets-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('refuses a sidecar with no code file that is not UTF-8', async () => {
    writeFileSync(join(dir, 'draft.json'), Buffer.from([...Buffer.from('{"name":"'), 0xE9, ...Buffer.from('"}')]))

    const problems: Array<{file: string; message: string}> = []
    await validateSnippets(dir, problems, () => dir)

    expect(problems).toEqual([{file: join(dir, 'draft.json'), message: expect.stringMatching(/UTF-8/iu)}])
  })
})
