import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import type {Problem} from '../../../src/adapters/files/validate-files.js'

import {validateApps} from '../../../src/resources/app/validate.js'

describe('validateApps', () => {
  it('checks each loopress.app.json, builds nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lps-app-validate-'))
    try {
      for (const [name, config] of [['good', '{}'], ['bad-json', '{'], ['bad-routing', '{"routing": "history"}']] as const) {
        mkdirSync(join(root, name))
        writeFileSync(join(root, name, 'loopress.app.json'), config)
      }

      mkdirSync(join(root, 'not-an-app'))
      mkdirSync(join(root, 'bad-name'))
      writeFileSync(join(root, 'bad-name', 'loopress.app.json'), '{"name": "BAD_NAME"}')
      mkdirSync(join(root, 'dir-config', 'loopress.app.json'), {recursive: true})
      const problems: Problem[] = []
      const checked = await validateApps(root, problems, () => root)
      expect(checked).toBe(5)
      expect(problems).toHaveLength(4)
      expect(problems.map((problem) => problem.message)).toEqual(expect.arrayContaining([
        expect.stringContaining('is not valid JSON'),
        expect.stringContaining('routing "history" is not supported'),
        expect.stringContaining('Invalid app name "BAD_NAME"'),
        expect.stringContaining('EISDIR'),
      ]))
      expect(await validateApps(join(root, 'missing'), [], () => root)).toBe(0)
    } finally {
      rmSync(root, {force: true, recursive: true})
    }
  })
})
