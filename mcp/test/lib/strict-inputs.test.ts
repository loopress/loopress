import {describe, expect, it} from 'vitest'
import {z} from 'zod'

import {strictInput} from '../../src/lib/strict-inputs.js'

describe('strictInput', () => {
  const schema = strictInput({endpoint: z.string().optional(), env: z.string().optional(), grep: z.string().optional()})

  it('lets a searched text start with "-"', () => {
    expect(schema.safeParse({endpoint: '-api', grep: '-1'}).success).toBe(true)
  })

  it('refuses it for an input passed as its own argument', () => {
    expect(schema.safeParse({env: '--yes'}).success).toBe(false)
  })
})
