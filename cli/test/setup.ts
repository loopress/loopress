import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach} from 'vitest'

import {resetCloudBudget} from '../src/adapters/cloud/cloud-budget.js'
import {resetSiteSnapshotWarning} from '../src/adapters/state/site-snapshots.js'
import {authManager} from '../src/config/auth.manager.js'
import {configManager} from '../src/config/project-config.manager.js'

// Real CLI runs get their directories from the `init` hook (src/hooks/init.ts), which reads
// oclif's native `config.configDir`/`config.dataDir`. Tests instantiate commands directly and
// never go through that hook, so configure the singletons here against a fresh temp directory
// per test file. Otherwise any test that forgets to stub every mutating method would throw
// (configDir/dataDir unset) instead of exercising real behavior.
const fakeDir = mkdtempSync(join(tmpdir(), 'lps-test-config-'))
configManager.setConfigDir(fakeDir)
authManager.setDataDir(fakeDir)

// The cloud budget and the unsupported-snapshots warning are module state shared by every call of
// a run: a test that spends them must not change what the next test sees, whatever order they run in.
beforeEach(() => {
  resetCloudBudget()
  resetSiteSnapshotWarning()
})
