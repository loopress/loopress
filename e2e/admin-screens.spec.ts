import type {Page} from '@playwright/test'

import {expect, test} from './helpers/environment.js'

// The plugin's wp-admin page, in the browser, for what only shows with the real answers of the site.
const root = (page: Page) => page.locator('#loopress-admin-root')
const currentTab = (page: Page) => root(page).locator('nav[aria-label="Loopress sections"] a[aria-current]')

test('Back to the page as the menu opens it shows the Overview tab', async ({page, wp}) => {
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress`)
  await expect(currentTab(page)).toHaveText('Overview')
  await root(page).getByRole('link', {name: 'Config'}).click()
  await expect(currentTab(page)).toHaveText('Config')

  await page.goBack()

  await expect(currentTab(page)).toHaveText('Overview')
})

// The REST URL a site with plain permalinks prints on the page. It answers whatever the permalinks
// are, so the setting every other spec relies on stays as it is.
test('the logs load through the REST URL of plain permalinks', async ({page, wp}) => {
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#overview`)
  await expect(currentTab(page)).toHaveText('Overview')
  test.skip((await root(page).getByRole('link', {name: 'Performance'}).count()) === 0, 'Loopress Full only')
  await page.evaluate((apiUrl) => {
    Object.assign((window as unknown as {loopressData: object}).loopressData, {apiUrl})
  }, `${wp.url}/index.php?rest_route=/loopress/v1`)

  const answer = page.waitForResponse((response) => response.url().includes('rest_route=/loopress/v1/performance'))
  await root(page).getByRole('link', {name: 'Performance'}).click()

  expect((await answer).status()).toBe(200)
  await expect(root(page).getByText('Slow and failed requests')).toBeVisible()
  await expect(root(page).getByText('Failed to load the profile log.')).toHaveCount(0)
})

test('a list that could not be read is an error, never "nothing pushed yet"', async ({page, wp}) => {
  // What `display_errors` and a plugin that raises a notice do to every REST answer.
  await page.route('**/loopress/v1/menus*', async (route) => {
    const response = await route.fetch()
    await route.fulfill({body: `<br /><b>Deprecated</b>: x<br />${await response.text()}`, response})
  })

  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#config`)

  await expect(root(page).getByText(/answer could not be read/).first()).toBeVisible()
  await expect(root(page).getByText('No menus yet.')).toHaveCount(0)
})

for (const dir of ['ltr', 'rtl']) {
  test(`a table header sits on the same side as its column (${dir})`, async ({page, wp}) => {
    await page.route('**/loopress/v1/menus*', (route) => route.fulfill({json: [{items: [], name: 'Main menu', slug: 'main'}]}))
    await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#config`)
    await expect(root(page).getByRole('cell', {name: 'Main menu'})).toBeVisible()

    const gap = await root(page)
      .locator('table', {hasText: 'Main menu'})
      .evaluate((table, direction) => {
        document.documentElement.dir = direction
        document.body.style.direction = direction
        const side = (cell: Element | null) => {
          const range = document.createRange()
          range.selectNodeContents(cell!)
          const box = range.getBoundingClientRect()
          return direction === 'rtl' ? box.right : box.left
        }

        return Math.abs(side(table.querySelector('th')) - side(table.querySelector('td')))
      }, dir)

    expect(gap).toBeLessThan(2)
  })
}
