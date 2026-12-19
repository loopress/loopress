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
      const problems: Problem[] = []
      const checked = await validateApps(root, problems, () => root)
      expect(checked).toBe(3)
      expect(problems.map((problem) => problem.message)).toEqual([
        expect.stringContaining('is not valid JSON'),
        expect.stringContaining('routing "history" is not supported'),
      ])
      expect(await validateApps(join(root, 'missing'), [], () => root)).toBe(0)
    } finally {
      rmSync(root, {force: true, recursive: true})
    }
  })
})
