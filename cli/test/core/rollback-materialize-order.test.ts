import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect, it, vi} from 'vitest'

import {materializeSnapshot} from '../../src/core/rollback-materialize.js'

const events = vi.hoisted((): string[] => [])
vi.mock('../../src/resources/behaviors.js', () => ({
  RESOURCE_BEHAVIORS: {
    demo: {
      rollback: {
        async materialize(id: string) {
          events.push(`start ${id}`)
          await new Promise((resolve) => {
            setTimeout(resolve, 2)
          })
          events.push(`end ${id}`)
        },
      },
    },
  },
}))

it('writes one item at a time: two items can share a file (the menu locations)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lps-materialize-'))
  try {
    await materializeSnapshot('demo', {a: 1, b: 2}, dir)
  } finally {
    rmSync(dir, {force: true, recursive: true})
  }

  expect(events).toEqual(['start a', 'end a', 'start b', 'end b'])
})
