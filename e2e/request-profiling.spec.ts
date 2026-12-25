import type {APIRequestContext} from '@playwright/test'

import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import type {WpCredentials} from './helpers/environment.js'

import {expect, test} from './helpers/environment.js'
import {restDelete, restGet, restPut, uniqueSlug} from './helpers/rest.js'

interface Logs {
  debug: {locked: boolean; until: null | number}
  lines: string[]
  profiling: boolean
  source: string
}

interface ProfileLine {
  action?: string
  dbMs?: number
  ms: number
  reasons: string[]
  registered?: boolean
  route?: string
  sql: {caller?: string; query: string}[]
}

async function logs(request: APIRequestContext, wp: WpCredentials, source: string): Promise<Logs> {
  const response = await restGet(request, wp, `loopress/v1/logs?source=${source}`)
  expect(response.status()).toBe(200)
  return (await response.json()) as Logs
}

// The server answers with another log when the one asked for does not exist yet.
async function routeLines(request: APIRequestContext, wp: WpCredentials, source: string, route: string): Promise<ProfileLine[]> {
  const log = await logs(request, wp, source)
  if (log.source !== source) return []
  // By its end: a site's own secrets are removed from the logs by value, and the test sites'
  // database password can be `loopress`, part of the namespace.
  const end = route.replace('/loopress-api/', '/')
  return log.lines.map((line) => JSON.parse(line) as ProfileLine).filter((line) => line.route?.endsWith(end))
}

function postsLines(request: APIRequestContext, wp: WpCredentials): Promise<ProfileLine[]> {
  return routeLines(request, wp, 'sample', '/wp/v2/posts')
}

async function threshold(request: APIRequestContext, wp: WpCredentials): Promise<{locked: boolean; threshold: 'off' | number}> {
  const response = await restGet(request, wp, 'loopress/v1/logs/threshold')
  expect(response.status()).toBe(200)
  return (await response.json()) as {locked: boolean; threshold: 'off' | number}
}

test.afterEach(async ({request, wp}) => {
  await restPut(request, wp, 'loopress/v1/logs/debug', {enabled: false})
  await restPut(request, wp, 'loopress/v1/logs/sample-rate', {sampleRate: 'auto'})
  // Refused, and not needed, where LOOPRESS_PROFILE is defined.
  await restPut(request, wp, 'loopress/v1/logs/threshold', {threshold: 500})
})

test('a slow request is logged with no wp-config.php change, and nothing once set to Off', async ({page, projectDir, request, runCli, wp}) => {
  const {locked, threshold: byDefault} = await threshold(request, wp)
  test.skip(locked, 'LOOPRESS_PROFILE is defined in wp-config.php, see e2e/README.md')
  expect(byDefault).toBe(500)

  const slug = uniqueSlug('slow')
  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  writeFileSync(
    join(projectDir, 'routes', `${slug}.php`),
    `<?php\ndeclare(strict_types=1);\n\nuse Loopress\\Api\\Attribute\\Permission;\n\nfinal class ${slug.replaceAll('-', '_')}\n{\n` +
      `    #[Permission(public: true)]\n    public function get(WP_REST_Request $request): array\n    {\n        usleep(600000);\n        return ['ok' => true];\n    }\n}\n`,
  )
  const push = await runCli(['route', 'push'])
  expect(push.exitCode, push.stderr).toBe(0)

  const route = `/loopress-api/v1/${slug}`
  const url = `${wp.url}/wp-json${route}`
  // Exact counts below: the automatic rate may already be under 100% on a site that has run before.
  expect((await restPut(request, wp, 'loopress/v1/logs/sample-rate', {sampleRate: 1})).status()).toBe(200)
  const counts = async () => {
    const found = [await routeLines(request, wp, 'profile', route), await routeLines(request, wp, 'sample', route)]
    return found.map((lines) => lines.length)
  }

  expect((await request.get(url)).status()).toBe(200)
  await expect.poll(counts).toEqual([1, 1])

  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#settings`)
  await page.getByRole('combobox', {name: 'Log requests slower than'}).selectOption('off')
  await expect.poll(async () => (await threshold(request, wp)).threshold).toBe('off')

  expect((await request.get(url)).status()).toBe(200)

  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#performance`)
  await page.getByRole('link', {name: 'Turn it on in Settings'}).click()
  const field = page.getByRole('combobox', {name: 'Log requests slower than'})
  await expect(field).toHaveValue('off')
  // A line lands just after its response: the page load above left it the time to.
  expect(await counts()).toEqual([1, 1])

  await field.selectOption('500')
  await expect.poll(async () => (await threshold(request, wp)).threshold).toBe(500)
  expect((await request.get(url)).status()).toBe(200)
  await expect.poll(counts).toEqual([2, 2])
})

test('the threshold is locked where wp-config.php sets it', async ({page, request, wp}) => {
  const {locked, threshold: value} = await threshold(request, wp)
  test.skip(!locked, 'needs LOOPRESS_PROFILE in wp-config.php, see e2e/README.md')

  expect((await restPut(request, wp, 'loopress/v1/logs/threshold', {threshold: 'off'})).status()).toBe(409)
  expect((await threshold(request, wp)).threshold).toBe(value)

  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#settings`)
  const field = page.getByRole('combobox', {name: 'Log requests slower than'})
  await expect(field).toBeDisabled()
  await expect(field).toHaveValue(String(value))
  await expect(page.getByText(/^Set in wp-config\.php/)).toBeVisible()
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

// What an hourly report to the console may name: never a path or an action a visitor made up.
test('a line says its route or ajax action exists only when it does', async ({request, wp}) => {
  test.skip((await threshold(request, wp)).threshold === 'off', 'LOOPRESS_PROFILE turns profiling off, see e2e/README.md')
  expect((await restPut(request, wp, 'loopress/v1/logs/sample-rate', {sampleRate: 1})).status()).toBe(200)
  const nobody = uniqueSlug('nobody')

  await request.get(`${wp.url}/wp-json/wp/v2/posts`)
  await request.get(`${wp.url}/wp-json/wp/v2/${nobody}`)
  await request.get(`${wp.url}/wp-admin/admin-ajax.php?action=heartbeat`)
  await request.get(`${wp.url}/wp-admin/admin-ajax.php?action=${nobody}`)

  const marks = async () => {
    const lines = (await logs(request, wp, 'sample')).lines.map((line) => JSON.parse(line) as ProfileLine)
    const mark = (match: (line: ProfileLine) => boolean) => lines.findLast(match)?.registered ?? (lines.some(match) ? false : null)
    return [
      mark((line) => line.route === '/wp/v2/posts'),
      mark((line) => line.route === `/wp/v2/${nobody}`),
      mark((line) => line.action === 'heartbeat'),
      mark((line) => line.action === nobody),
    ]
  }

  await expect.poll(marks).toEqual([true, false, true, false])
})

test('a sampled request shows up in the Performance and Logs tabs', async ({page, request, wp}) => {
  test.skip((await threshold(request, wp)).threshold === 'off', 'LOOPRESS_PROFILE turns profiling off, see e2e/README.md')
  await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#performance`)
  await page.getByRole('button', {name: 'Sampled requests'}).click()
  await page.getByRole('combobox', {name: 'Sampled requests'}).selectOption('1')
  await expect
    .poll(async () => (await restGet(request, wp, 'loopress/v1/logs/sample-rate')).json())
    .toEqual({current: 1, sampleRate: 1})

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
  test.skip((await threshold(request, wp)).threshold === 'off', 'LOOPRESS_PROFILE turns profiling off, see e2e/README.md')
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

test('a hook that throws shows in the Performance tab with its line in the repo, while the page answers 200', async ({
  page,
  projectDir,
  request,
  runCli,
  wp,
}) => {
  test.skip((await threshold(request, wp)).threshold === 'off', 'LOOPRESS_PROFILE turns profiling off, see e2e/README.md')
  const slug = `throws-${Date.now()}`
  const code = [
    '<?php',
    '',
    'declare(strict_types=1);',
    '',
    'use Loopress\\Hooks\\Attribute\\Filter;',
    '',
    `final class Throws${Date.now()}`,
    '{',
    "    #[Filter('robots_txt')]",
    '    public function edit(string $text): string',
    '    {',
    "        throw new \\DomainException('jane@example.com');",
    '    }',
    '}',
    '',
  ]
  mkdirSync(join(projectDir, 'hooks'), {recursive: true})
  writeFileSync(join(projectDir, 'hooks', `${slug}.php`), code.join('\n'))

  try {
    const push = await runCli(['hook', 'push'])
    expect(push.exitCode, push.stderr).toBe(0)

    // Loopress catches the error: nothing shows from the outside.
    const response = await request.get(`${wp.url}/?robots=1`)
    expect(response.status()).toBe(200)

    const place = `hooks/${slug}.php:${code.findIndex((line) => line.includes('throw new')) + 1}`
    await expect(async () => {
      await page.goto(`${wp.url}/wp-admin/admin.php?page=loopress#performance`)
      await page.reload()
      const row = page.getByRole('row').filter({hasText: place})
      await expect(row).toContainText('DomainException', {timeout: 3000})
      await expect(row).toContainText(`filter ${slug}.php::edit`)
      await expect(row).toContainText('at least 1 time')
    }).toPass({timeout: 20_000})

    const {lines} = await logs(request, wp, 'profile')
    expect(lines.join('\n')).not.toContain('jane@example.com')
  } finally {
    const removed = await restDelete(request, wp, `loopress/v1/hook-files?filename=${encodeURIComponent(slug)}`)
    expect([200, 404]).toContain(removed.status())
  }
})
