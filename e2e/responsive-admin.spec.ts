import {expect, test} from './helpers/environment.js'
import {restDelete, restPost, uniqueSlug} from './helpers/rest.js'

// The plugin's wp-admin app must never scroll the page sideways on a phone: wide tables scroll
// in their own container, header and action bars wrap, the tab strip scrolls. Checked on every
// tab of the installed edition at 360px (phone) and 782px (where wp-admin folds its menu).
const TABS = ['overview', 'config', 'code', 'dependencies', 'performance', 'logs', 'settings']

for (const width of [360, 782]) {
  test(`plugin admin has no horizontal page scroll at ${width}px`, async ({page, wp}) => {
    await page.setViewportSize({height: 800, width})

    for (const tab of TABS) {
      // A new page each time: with only the hash changing, the previous tab could be measured.
      await page.goto('about:blank')
      await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#${tab}`)
      await expect(page.locator('#loopress-admin-root nav[aria-label="Loopress sections"] a').first()).toBeVisible({timeout: 15_000})
      await expect(page.getByTestId('skeleton')).toHaveCount(0, {timeout: 15_000})
      // The Light edition only has the overview and config tabs: the hash then falls back to overview.
      const metrics = await page.evaluate(() => ({
        inner: window.innerWidth,
        scroll: document.documentElement.scrollWidth,
      }))
      expect(metrics.scroll, `tab ${tab} at ${width}px`).toBeLessThanOrEqual(metrics.inner)
    }
  })
}

test('plugin admin header actions stay inside the viewport at 360px', async ({page, wp}) => {
  await page.setViewportSize({height: 800, width: 360})
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#overview`)
  await expect(page.locator('#loopress-admin-root nav[aria-label="Loopress sections"] a').first()).toBeVisible({timeout: 15_000})

  // The header actions (Full's "Check for updates") wrap below the title instead of being clipped.
  const boxes = await page.locator('#loopress-admin-root [class*="__header-actions"] :is(button,a)').evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect()
      return {left: box.left, right: box.right, text: element.textContent ?? ''}
    }),
  )
  for (const box of boxes) {
    expect(box.left, box.text).toBeGreaterThanOrEqual(0)
    expect(box.right, box.text).toBeLessThanOrEqual(360)
  }
})

test('plugin admin table cells never split a word at 360px', async ({page, request, wp}) => {
  // Its own row: on a site no other spec has written to yet, the tab has no table at all.
  const slug = uniqueSlug('e2erow')
  const created = await restPost(request, wp, 'loopress/v1/post-types', {args: {labels: {name: 'E2E rows'}, public: true}, slug})
  expect(created.ok()).toBe(true)
  try {
    await page.setViewportSize({height: 800, width: 360})
    await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#config`)
    await expect(page.locator('#loopress-admin-root table td').first()).toBeVisible({timeout: 15_000})

    // A narrow column must grow (its table scrolls) rather than break "Posts" into "Post s":
    // each cell is at least as wide as its longest word (a hyphen is a native break point, so
    // "e2e-menu-rb-1" counts as its parts).
    const narrow = await page.locator('#loopress-admin-root table td').evaluateAll((cells) =>
      cells.flatMap((cell) => {
        const word = (cell.textContent ?? '').split(/[\s-]+/).reduce((a, b) => (b.length > a.length ? b : a), '')
        if (!word) return []
        const probe = document.createElement('span')
        probe.style.whiteSpace = 'nowrap'
        probe.style.position = 'absolute'
        probe.textContent = word
        cell.append(probe)
        const wordWidth = probe.getBoundingClientRect().width
        probe.remove()
        const style = getComputedStyle(cell)
        const content = cell.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
        return wordWidth > content + 1 ? [`${word}: ${Math.round(wordWidth)}px in ${Math.round(content)}px`] : []
      }),
    )
    expect(narrow).toEqual([])
  } finally {
    const deleted = await restDelete(request, wp, `loopress/v1/post-types/${slug}`)
    expect.soft(deleted.ok(), `delete ${slug}: ${deleted.status()}`).toBe(true)
  }
})

test('plugin admin header sits below the admin bar once scrolled', async ({page, wp}) => {
  await page.setViewportSize({height: 800, width: 1280})
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#overview`)
  await expect(page.locator('#loopress-admin-root nav[aria-label="Loopress sections"] a').first()).toBeVisible({timeout: 15_000})

  // The sticky header's offset follows the admin bar: a header sliding under the bar means the
  // selector that offsets it no longer matches admin-ui's markup.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  const gap = await page.evaluate(() => {
    const bar = document.querySelector('#wpadminbar')?.getBoundingClientRect()
    const header = document.querySelector('#loopress-admin-root .lp-page > :first-child')?.getBoundingClientRect()
    return bar && header ? header.top - bar.bottom : null
  })
  expect(gap).not.toBeNull()
  expect(gap).toBeGreaterThanOrEqual(0)
})
