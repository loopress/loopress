import {readFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'

// The WordPress and PHP versions come from the real plugin endpoint, which unit tests only mock.

test('lps status --env prints the WordPress and PHP minors the site runs', async ({runCli}) => {
  const result = await runCli(['status', '--env', 'local'])

  expect(result.exitCode, result.stderr).toBe(0)
  expect(result.stdout).toMatch(/Runtime: {2}WordPress \d+\.\d+, PHP \d+\.\d+/u)
})

// A production environment is refused over plain HTTP, which is all the test site offers: the
// production side of this is covered by the unit tests.
test('lps pull of a local environment does not record runtime in loopress.json', async ({projectDir, runCli}) => {
  const result = await runCli(['pull', '--env', 'local', '--yes'])

  expect(result.exitCode, result.stderr).toBe(0)
  expect(JSON.parse(readFileSync(join(projectDir, 'loopress.json'), 'utf8'))).not.toHaveProperty('runtime')
})
