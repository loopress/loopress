import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'

// The wp-admin app reads `composerWritable` from the data the plugin prints on its page. Printed
// through wp_localize_script(), `false` reached the page as "" and the read-only Dependencies tab
// never showed. A hook puts the site in the state a production site reports (file mods allowed,
// Composer not writable): switching WP_ENVIRONMENT_TYPE would change it for every later spec.
const HOOK = 'e2e-composer-read-only'

test.afterEach(async ({runCli}) => {
  await runCli(['hook', 'rm', HOOK, '--yes'])
})

test('the Dependencies tab is read-only where Composer is not writable', async ({page, projectDir, runCli, wp}) => {
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#dependencies`)
  const root = page.locator('#loopress-admin-root')
  await expect(root.getByRole('tab').first()).toBeVisible({timeout: 15_000})
  // Light has no Composer and no Dependencies tab: nothing to check there.
  test.skip((await root.getByRole('tab', {name: 'Dependencies'}).count()) === 0, 'Light edition')

  mkdirSync(join(projectDir, 'hooks'), {recursive: true})
  writeFileSync(
    join(projectDir, 'hooks', `${HOOK}.php`),
    `<?php\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Filter;\n\nfinal class E2eComposerReadOnly\n{\n` +
      `    #[Filter('loopress_admin_data', priority: 20)]\n    public function readOnly(array $data): array\n    {\n` +
      `        $data['fileModsAllowed'] = true;\n        $data['composerWritable'] = false;\n        return $data;\n    }\n}\n`,
  )
  const push = await runCli(['hook', 'push', '--yes', '--overwrite'])
  expect(push.exitCode, output(push)).toBe(0)

  await page.reload()

  await expect(root.getByText('Dependencies are read-only here')).toBeVisible({timeout: 15_000})
  await expect(root.getByText('Add a package')).toHaveCount(0)
  await expect(root.getByRole('button', {name: 'Remove'})).toHaveCount(0)
})
