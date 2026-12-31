import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import type {WpCredentials} from './helpers/environment.js'

import {expect, output, test} from './helpers/environment.js'
import {restGet, uniqueSlug} from './helpers/rest.js'

// Dynamic blocks (blocks/<slug>/): what WordPress actually renders for loopress/<slug>, read
// from core's own block renderer endpoint, not from the Loopress block-files endpoint under test.

function writeBlock(projectDir: string, slug: string, render: string): void {
  const dir = join(projectDir, 'blocks', slug)
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'block.json'), JSON.stringify({apiVersion: 3, name: `loopress/${slug}`, title: 'E2E block'}, null, 2) + '\n')
  writeFileSync(join(dir, 'render.php'), render)
}

async function rendered(request: Parameters<typeof restGet>[0], wp: WpCredentials, slug: string): Promise<null | string> {
  const response = await restGet(request, wp, `wp/v2/block-renderer/loopress/${slug}?context=edit`)
  if (response.status() === 404) return null
  expect(response.ok(), await response.text()).toBe(true)
  return ((await response.json()) as {rendered: string}).rendered
}

// These tests share one site: what an earlier test removed or edited there leaves the resource
// drifted since its last push, which a fresh checkout's push refuses to overwrite. An empty
// push records a clean starting point.
test.beforeEach(async ({runCli}) => {
  await runCli(['block', 'push', '--overwrite'])
})

let declared = ''

test.afterEach(async ({runCli}) => {
  if (declared) await runCli(['block', 'rm', declared, '--yes'])
  declared = ''
})

test('a pushed block renders on the site, a re-push updates it and rollback restores the previous render', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = uniqueSlug('e2e-block-')
  declared = slug
  writeBlock(projectDir, slug, `<p class="${slug}">first <?= esc_html(strtoupper('render')) ?></p>\n`)

  const push = await runCli(['block', 'push'])
  expect(push.exitCode, output(push)).toBe(0)
  expect(push.stdout).toContain('All blocks pushed.')
  expect(await rendered(request, wp, slug)).toContain(`<p class="${slug}">first RENDER</p>`)

  writeBlock(projectDir, slug, `<p class="${slug}">second render</p>\n`)
  const again = await runCli(['block', 'push'])
  expect(again.exitCode, output(again)).toBe(0)
  expect(await rendered(request, wp, slug)).toContain('second render')

  const rollback = await runCli(['block', 'rollback', '--yes'])
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(await rendered(request, wp, slug)).toContain(`<p class="${slug}">first RENDER</p>`)
})

test('block rm needs --yes, takes the block off the site, and rollback puts it back', async ({projectDir, request, runCli, wp}) => {
  const slug = uniqueSlug('e2e-block-')
  declared = slug
  writeBlock(projectDir, slug, `<p class="${slug}">kept</p>\n`)
  mkdirSync(join(projectDir, 'pages'), {recursive: true})
  writeFileSync(join(projectDir, 'pages', `${slug}.html`), `<!-- wp:loopress/${slug} /-->\n`)
  const push = await runCli(['block', 'push'])
  expect(push.exitCode, output(push)).toBe(0)

  const refused = await runCli(['block', 'rm', slug])
  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).toContain('needs confirmation. Re-run with --yes.')
  expect(await rendered(request, wp, slug)).toContain('kept')

  const removed = await runCli(['block', 'rm', slug, '--yes'])
  expect(removed.exitCode, output(removed)).toBe(0)
  // A page of the project still placing the block is named, it renders nothing there now.
  expect(output(removed)).toContain(`loopress/${slug} is still used in pages/${slug}.html`)
  expect(await rendered(request, wp, slug)).toBeNull()

  const rollback = await runCli(['block', 'rollback', '--yes'])
  expect(rollback.exitCode, output(rollback)).toBe(0)
  expect(await rendered(request, wp, slug)).toContain('kept')
})

// Read from a real page in a browser: only there does the import have to resolve. No theme loads
// @wordpress/a11y by itself, which would hide a missing declaration.
test("a block's view.js can import a WordPress script module", async ({page, projectDir, requestUtils, runCli, wp}) => {
  const slug = uniqueSlug('e2e-block-')
  declared = slug
  writeBlock(projectDir, slug, `<p class="${slug}">before</p>\n`)
  const dir = join(projectDir, 'blocks', slug)
  writeFileSync(join(dir, 'block.json'), JSON.stringify({apiVersion: 3, name: `loopress/${slug}`, title: 'E2E block', viewScriptModule: 'file:./view.js'}))
  writeFileSync(join(dir, 'view.js'), `import {speak} from '@wordpress/a11y'\ndocument.querySelector('.${slug}').textContent = typeof speak\n`)
  mkdirSync(join(projectDir, 'pages'), {recursive: true})
  writeFileSync(join(projectDir, 'pages', `${slug}.html`), `<!--\ntitle: E2E ${slug}\nstatus: publish\n-->\n<!-- wp:loopress/${slug} /-->\n`)

  const blocks = await runCli(['block', 'push'])
  expect(blocks.exitCode, output(blocks)).toBe(0)
  const pages = await runCli(['page', 'push'])
  expect(pages.exitCode, output(pages)).toBe(0)

  const [created] = await requestUtils.rest<Array<{id: number}>>({params: {slug}, path: '/wp/v2/pages'})
  await page.goto(`${wp.url}/?page_id=${created.id}`)
  await expect(page.locator(`.${slug}`)).toHaveText('function')

  await requestUtils.rest({method: 'DELETE', params: {force: true}, path: `/wp/v2/pages/${created.id}`})
})
