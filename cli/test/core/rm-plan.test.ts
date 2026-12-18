import {describe, expect, it} from 'vitest'

import {planRm, type RmPlanInput} from '../../src/core/rm-plan.js'

const input = (overrides: Partial<RmPlanInput> = {}): RmPlanInput => ({dryRun: false, interactive: true, unattended: 'refuse', yes: false, ...overrides})

describe('planRm', () => {
  it('stops at the plan on a dry run, whatever the other flags', () => {
    expect(planRm(input({dryRun: true, interactive: false}))).toEqual({action: 'dry-run'})
    expect(planRm(input({dryRun: true, yes: true}))).toEqual({action: 'dry-run'})
  })

  it('asks first in a TTY, and always snapshots before deleting', () => {
    expect(planRm(input())).toEqual({action: 'remove', confirm: true, snapshotFirst: true})
  })

  it('skips the prompt with --yes', () => {
    expect(planRm(input({interactive: false, yes: true}))).toEqual({action: 'remove', confirm: false, snapshotFirst: true})
  })

  it('refuses outside a TTY with no --yes, naming the flag', () => {
    expect(planRm(input({interactive: false}))).toEqual({action: 'refuse', flag: '--yes'})
  })

  it('removes with no prompt outside a TTY for a resource that does so', () => {
    expect(planRm(input({interactive: false, unattended: 'remove'}))).toEqual({action: 'remove', confirm: false, snapshotFirst: true})
  })
})
