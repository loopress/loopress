import {expect, test} from './helpers/environment.js'

// The plugin's row on the Plugins screen links to the Loopress page, whichever edition is installed.
test('the Plugins screen row has a Settings link to the Loopress page', async ({page, wp}) => {
  await page.goto(`${wp.url}/wp-admin/plugins.php`)
  const row = page.locator('tr[data-slug^="loopress"]').first()
  await expect(row.getByRole('link', {exact: true, name: 'Settings'})).toHaveAttribute(
    'href',
    /admin\.php\?page=loopress$/,
  )
})
