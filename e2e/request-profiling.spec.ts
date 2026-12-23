import type {APIRequestContext} from '@playwright/test'

import type {WpCredentials} from './helpers/environment.js'

import {expect, test} from './helpers/environment.js'
import {restGet, restPut} from './helpers/rest.js'

interface Logs {
  debug: {locked: boolean; until: null | number}
  lines: string[]
  profiling: boolean
  source: string
}

interface ProfileLine {
  dbMs?: number
  ms: number
  reasons: string[]
  route?: string
  sql: {caller?: string; query: string}[]
}

async function logs(request: APIRequestContext, wp: WpCredentials, source: string): Promise<Logs> {
  const response = await restGet(request, wp, `loopress/v1/logs?source=${source}`)
  expect(response.status()).toBe(200)
  return (await response.json()) as Logs
}

// The server answers with another log when the one asked for does not exist yet.
async function postsLines(request: APIRequestContext, wp: WpCredentials): Promise<ProfileLine[]> {
  const log = await logs(request, wp, 'sample')
  if (log.source !== 'sample') return []
  return log.lines.map((line) => JSON.parse(line) as ProfileLine).filter((line) => line.route === '/wp/v2/posts')
}

test.beforeEach(async ({request, wp}) => {
  // LOOPRESS_PROFILE is a wp-config.php constant, no test can set it over HTTP. The CI job defines it.
  const {profiling} = await logs(request, wp, 'profile')
  test.skip(!profiling && !process.env.CI, 'needs LOOPRESS_PROFILE in wp-config.php, see e2e/README.md')
  expect(profiling, 'LOOPRESS_PROFILE is defined').toBe(true)
})

test.afterEach(async ({request, wp}) => {
  await restPut(request, wp, 'loopress/v1/logs/debug', {enabled: false})
  await restPut(request, wp, 'loopress/v1/logs/sample-rate', {sampleRate: 0.1})
})

test('Server-Timing is sent to an administrator, never to a visitor', async ({request, wp}) => {
  const admin = await restGet(request, wp, 'wp/v2/posts')
  expect(admin.headers()['server-timing']).toMatch(/^wp;dur=[\d.]+/)

  const visitor = await request.get(`${wp.url}/wp-json/wp/v2/posts`)
  expect(visitor.status()).toBe(200)
  expect(visitor.headers()['server-timing']).toBeUndefined()

  const refused = await request.get(`${wp.url}/wp-json/loopress/v1/logs`)
  expect(refused.status()).toBe(401)
})

test('a sampled request shows up in the Performance and Logs tabs', async ({page, request, wp}) => {
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#performance`)
  await page.getByRole('button', {name: 'Sampled requests'}).click()
  await page.getByRole('combobox', {name: 'Sampled requests'}).selectOption('1')
  await expect
    .poll(async () => (await restGet(request, wp, 'loopress/v1/logs/sample-rate')).json())
    .toEqual({sampleRate: 1})

  // `_embed`: the author embedded in each post must not rename the request's route.
  for (let i = 0; i < 5; i++) {
    const response = await request.get(`${wp.url}/wp-json/wp/v2/posts?_embed`)
    expect(response.status()).toBe(200)
  }

  // Written once the response is sent, so it can land just after it.
  await expect.poll(async () => (await postsLines(request, wp)).length).toBeGreaterThanOrEqual(5)

  await page.reload()
  const traffic = page.locator('table', {has: page.getByText('Requests (estimated)')})
  await expect(traffic.getByText('/wp/v2/posts').first()).toBeVisible()

  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#logs`)
  await page.getByRole('combobox', {name: 'File'}).selectOption('sample')
  await page.getByRole('textbox', {name: 'Filter'}).fill('/wp/v2/posts')
  await expect(page.locator('#loopress-admin-root pre')).toContainText('"route":"/wp/v2/posts"')
})

test('debug mode times the queries until it is turned off', async ({page, request, wp}) => {
  await restPut(request, wp, 'loopress/v1/logs/sample-rate', {sampleRate: 1})
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#performance`)
  const toggle = page.getByRole('checkbox', {name: 'Debug mode'})

  // click(), not check(): the box only changes once the server has answered.
  await toggle.click()
  await expect(toggle).toBeChecked()
  const {debug} = await logs(request, wp, 'profile')
  expect(debug.until).toBeGreaterThan(Date.now() / 1000)

  await request.get(`${wp.url}/wp-json/wp/v2/posts`)
  await expect.poll(async () => (await postsLines(request, wp)).at(-1)?.dbMs).toBeGreaterThan(0)
  const timed = (await postsLines(request, wp)).at(-1)
  expect(timed?.sql[0]?.caller).toBeTruthy()
  // No absolute server path in it.
  expect(JSON.stringify(timed)).not.toContain('/var/www/')

  await toggle.click()
  await expect(toggle).not.toBeChecked()
  const before = (await postsLines(request, wp)).length
  await request.get(`${wp.url}/wp-json/wp/v2/posts`)
  await expect.poll(async () => (await postsLines(request, wp)).length).toBeGreaterThan(before)
  expect((await postsLines(request, wp)).at(-1)).not.toHaveProperty('dbMs')
})
