import {describe, expect, it} from 'vitest'

import {loadLibraries} from '../../helpers/source-files.js'

// Each test below imports its own command file: load the libraries first (see loadLibraries).
await loadLibraries()

// Imports the six route commands directly: `Config.load` would load every command of the CLI,
// which makes every module "covered" by this one test and hides weak assertions elsewhere.
const EXPECTED_ALIASES: Record<string, string[]> = {
  diff: ['api:diff'],
  list: ['api:list'],
  pull: ['api:pull'],
  push: ['api:push'],
  rm: ['api:rm', 'api:remove'],
  rollback: ['api:rollback'],
}

describe('lps api, renamed lps route', () => {
  it.each(Object.keys(EXPECTED_ALIASES))('route %s still answers to its old api name', async (action) => {
    const mod = (await import(`../../../src/commands/route/${action}.ts`)) as {
      default: {hidden?: boolean; hiddenAliases?: string[]}
    }
    expect(mod.default.hiddenAliases).toEqual(EXPECTED_ALIASES[action])
    expect(mod.default.hidden).toBeFalsy()
  })
})
