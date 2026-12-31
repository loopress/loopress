import {existsSync, mkdirSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {authHeader} from './helpers/rest.js'

// `lps theme child` writes theme/templates/*.html and theme/parts/*.html as the files of a
// <parent>-loopress child theme. Same block parent as theme-styles-sync.spec.ts (core ships it).
const BLOCK_THEME = 'twentytwentyfour'
const CHILD_THEME = `${BLOCK_THEME}-loopress`


function writeTemplate(projectDir: string, kind: 'parts' | 'templates', slug: string, html: string): string {
  const dir = join(projectDir, 'theme', kind)
  mkdirSync(dir, {recursive: true})
  const file = join(dir, `${slug}.html`)
  writeFileSync(file, html)
  return file
}

function paragraph(text: string): string {
  return `<!-- wp:paragraph -->\n<p>${text}</p>\n<!-- /wp:paragraph -->\n`
}

function snapshotCount(projectDir: string): number {
  const dir = join(projectDir, '.loopress', 'snapshots', 'theme-template')
  return existsSync(dir) ? readdirSync(dir, {recursive: true}).length : 0
}

// Both: a posts-on-front site renders front-page.html when the theme has one, home.html otherwise.
function writeHome(projectDir: string, marker: string): void {
  const html = `<!-- wp:template-part {"slug":"header"} /-->\n${paragraph(marker)}`
  writeTemplate(projectDir, 'templates', 'home', html)
  writeTemplate(projectDir, 'templates', 'front-page', html)
}

// Changes the child theme's files on the server the way FTP does, behind Loopress's back: no REST
// endpoint can, so a route of this run does it.
function ftpRoute(className: string): string {
  return `<?php

declare(strict_types=1);

final class ${className}
{
    private const ROOT = WP_CONTENT_DIR . '/themes/${CHILD_THEME}/';

    public function get(WP_REST_Request $request): array
    {
        $file = self::ROOT . $request->get_param('path');

        return ['content' => is_file($file) ? file_get_contents($file) : null];
    }

    public function post(WP_REST_Request $request): array
    {
        $file = self::ROOT . $request->get_param('path');
        wp_mkdir_p(dirname($file));
        file_put_contents($file, $request->get_param('content'));
        // FTP can keep the date of the local file.
        touch($file, 1000000000);

        return ['written' => true];
    }
}
`
}

test.describe('theme child sync (block theme)', () => {
  let previousActiveTheme: string

  test.beforeAll(async ({requestUtils}) => {
    const themes = await requestUtils.rest<Array<{status: string; stylesheet: string}>>({path: '/wp/v2/themes'})
    previousActiveTheme = themes.find((theme) => theme.status === 'active')!.stylesheet
    await requestUtils.activateTheme(BLOCK_THEME)
  })

  test.afterAll(async ({requestUtils}) => {
    await requestUtils.activateTheme(previousActiveTheme)
  })

  // Leaves the child theme empty, whatever a test pushed into it. A templates directory holding
  // only a .gitkeep, since a missing or empty one makes the push refuse with "Nothing to push".
  test.afterEach(async ({projectDir, requestUtils, runCli}) => {
    await requestUtils.activateTheme(BLOCK_THEME)
    rmSync(join(projectDir, 'theme'), {force: true, recursive: true})
    mkdirSync(join(projectDir, 'theme', 'templates'), {recursive: true})
    writeFileSync(join(projectDir, 'theme', 'templates', '.gitkeep'), '')
    const cleanup = await runCli(['theme', 'child', 'push', '--yes', '--overwrite'])
    expect(cleanup.exitCode, output(cleanup)).toBe(0)
  })

  test('diff compares the theme CSS with the site, and stays clean once it is pushed', async ({projectDir, runCli}) => {
    writeTemplate(projectDir, 'templates', 'single', paragraph('css diff'))
    mkdirSync(join(projectDir, 'theme', 'css'), {recursive: true})
    const css = join(projectDir, 'theme', 'css', 'style.css')
    writeFileSync(css, '.e2e-css { color: red }\n')
    const pushed = await runCli(['theme', 'child', 'push', '--yes', '--overwrite'])
    expect(pushed.exitCode, output(pushed)).toBe(0)

    for (const command of [['theme', 'child', 'diff'], ['diff', '--only', 'template,css']]) {
      writeFileSync(css, '.e2e-css { color: red }\n')
      const clean = await runCli(command)
      expect(clean.exitCode, output(clean)).toBe(0)

      writeFileSync(css, '.e2e-css { color: blue }\n')
      const drifted = await runCli([...command, '--json'])
      expect(drifted.exitCode, output(drifted)).toBe(1)
      expect(JSON.parse(drifted.stdout)).toMatchObject({drift: true, resources: {css: {changed: [{id: 'style.css'}]}, template: {changed: []}}})
    }
  })

  test('pushes a template and a part as a child theme that renders them once activated, never activating it itself', async ({
    projectDir,
    request,
    requestUtils,
    runCli,
    wp,
  }) => {
    const marker = `E2E template marker ${Date.now()}`
    const partMarker = `E2E header part ${Date.now()}`
    writeHome(projectDir, marker)
    writeTemplate(projectDir, 'parts', 'header', paragraph(partMarker))

    const push = await runCli(['theme', 'child', 'push'])
    expect(push.exitCode, output(push)).toBe(0)
    expect(push.stdout).toContain(`Child theme ${CHILD_THEME} written.`)
    expect(output(push)).toContain(`${CHILD_THEME} is not the active theme, so nothing changed on the site yet`)

    const before = await request.get(`${wp.url}/`)
    expect(await before.text()).not.toContain(marker)

    await requestUtils.activateTheme(CHILD_THEME)
    const after = await request.get(`${wp.url}/`)
    const html = await after.text()
    expect(html).toContain(marker)
    expect(html).toContain(partMarker)

    const list = await runCli(['theme', 'child', 'list', '--json'])
    expect(JSON.parse(list.stdout)).toMatchObject({
      active: true,
      exists: true,
      parent: BLOCK_THEME,
      parts: ['header'],
      stylesheet: CHILD_THEME,
    })
    expect((JSON.parse(list.stdout) as {templates: string[]}).templates.toSorted((a, b) => a.localeCompare(b))).toEqual(['front-page', 'home'])
  })

  test('a second push of the same files rewrites nothing and stores no snapshot', async ({projectDir, runCli}) => {
    writeHome(projectDir, `E2E unchanged ${Date.now()}`)
    writeTemplate(projectDir, 'parts', 'header', paragraph('E2E unchanged header'))
    mkdirSync(join(projectDir, 'theme', 'css'), {recursive: true})
    writeFileSync(join(projectDir, 'theme', 'css', 'style.css'), '.e2e-unchanged { margin: 0 }\n')
    const first = await runCli(['theme', 'child', 'push'])
    expect(first.exitCode, output(first)).toBe(0)
    const snapshots = () => snapshotCount(projectDir)
    const before = snapshots()

    const second = await runCli(['theme', 'child', 'push'])
    expect(second.exitCode, output(second)).toBe(0)
    expect(second.stdout).toContain(`Child theme ${CHILD_THEME} already up to date.`)
    expect(snapshots()).toBe(before)
  })

  test('the child mirrors the project: a template removed locally is removed from it on the next push', async ({
    projectDir,
    runCli,
  }) => {
    writeTemplate(projectDir, 'templates', 'single', paragraph('E2E single'))
    const archive = writeTemplate(projectDir, 'templates', 'archive', paragraph('E2E archive'))
    expect((await runCli(['theme', 'child', 'push'])).exitCode).toBe(0)

    rmSync(archive)
    const push = await runCli(['theme', 'child', 'push'])
    expect(push.exitCode).toBe(0)
    // Shown before it happens (rule 6).
    expect(push.stdout).toContain('Removing what the project no longer has: templates/archive')

    const list = await runCli(['theme', 'child', 'list', '--json'])
    expect((JSON.parse(list.stdout) as {templates: string[]}).templates).toEqual(['single'])
  })

  test('rollback puts back the child theme of the previous push: a template it removed, without the part it added', async ({
    projectDir,
    runCli,
  }) => {
    writeTemplate(projectDir, 'templates', 'single', paragraph('E2E rollback v1'))
    const archive = writeTemplate(projectDir, 'templates', 'archive', paragraph('E2E rollback archive'))
    expect((await runCli(['theme', 'child', 'push'])).exitCode).toBe(0)

    rmSync(archive)
    writeTemplate(projectDir, 'templates', 'single', paragraph('E2E rollback v2'))
    writeTemplate(projectDir, 'parts', 'header', paragraph('E2E rollback header'))
    expect((await runCli(['theme', 'child', 'push'])).exitCode).toBe(0)

    const rollback = await runCli(['theme', 'child', 'rollback', '--yes'])
    expect(rollback.exitCode, output(rollback)).toBe(0)

    const list = JSON.parse((await runCli(['theme', 'child', 'list', '--json'])).stdout) as {parts: string[]; templates: string[]}
    expect(list.templates.toSorted((a, b) => a.localeCompare(b))).toEqual(['archive', 'single'])
    expect(list.parts).toEqual([])
    // The local files are v2 again: the site holds v1 of single.html.
    const diff = await runCli(['diff', '--only', 'template'])
    expect(diff.stdout).toContain('single')
  })

  test('refuses every badly named file at once, before pushing anything', async ({projectDir, runCli}) => {
    writeTemplate(projectDir, 'templates', 'single', paragraph('E2E good'))
    writeTemplate(projectDir, 'templates', 'Bad Name', paragraph('E2E bad'))
    writeTemplate(projectDir, 'parts', 'Also_Bad', paragraph('E2E bad part'))

    const push = await runCli(['theme', 'child', 'push'])

    expect(push.exitCode).not.toBe(0)
    expect(output(push)).toContain('Nothing was pushed, fix these files first')
    expect(output(push)).toContain('Bad Name')
    expect(output(push)).toContain('Also_Bad')
    const list = await runCli(['theme', 'child', 'list', '--json'])
    expect((JSON.parse(list.stdout) as {templates: string[]}).templates).not.toContain('single')
  })

  test('refuses a template-part block pinned to another theme, which would silently bypass parts/', async ({projectDir, runCli}) => {
    writeTemplate(projectDir, 'templates', 'single', `<!-- wp:template-part {"slug":"header","theme":"${BLOCK_THEME}"} /-->\n`)

    const push = await runCli(['theme', 'child', 'push'])

    expect(push.exitCode).not.toBe(0)
    expect(output(push)).toContain('a template-part block has a "theme" attribute')
  })

  test('template diff is in sync right after a push, and flags a local edit', async ({projectDir, runCli}) => {
    const file = writeTemplate(projectDir, 'templates', 'single', paragraph('E2E diff one'))
    expect((await runCli(['theme', 'child', 'push'])).exitCode).toBe(0)

    const inSync = await runCli(['theme', 'child', 'diff'])
    expect(inSync.exitCode, output(inSync)).toBe(0)
    expect(inSync.stdout).toContain('Everything is in sync')

    writeFileSync(file, paragraph('E2E diff two'))
    const drifted = await runCli(['theme', 'child', 'diff'])
    expect(drifted.exitCode).toBe(1)
    expect(drifted.stdout).toContain('single')
  })

  test('--dry-run does not write the child theme', async ({projectDir, runCli}) => {
    writeTemplate(projectDir, 'templates', 'single', paragraph('E2E dry run'))

    const push = await runCli(['theme', 'child', 'push', '--dry-run'])

    expect(push.exitCode, output(push)).toBe(0)
    expect(push.stdout).toContain('[dry-run] created: templates/single')
    const list = await runCli(['theme', 'child', 'list', '--json'])
    expect((JSON.parse(list.stdout) as {templates: string[]}).templates).not.toContain('single')
  })

  test('files added and edited on the server stop the push and stay intact, --overwrite saves them for the rollback', async ({projectDir, request, runCli, wp}) => {
    const stamp = Date.now()
    const routeFile = join(projectDir, 'routes', `e2e-child-ftp-${stamp}.php`)
    const route = `${wp.url}/wp-json/loopress-api/v1/e2e-child-ftp-${stamp}`
    const headers = {Authorization: authHeader(wp)}
    const upload = async (path: string, content: string) => {
      const response = await request.post(route, {data: {content, path}, headers})
      expect(response.status(), await response.text()).toBe(200)
    }

    const onServer = async (path: string) => ((await (await request.get(route, {headers, params: {path}})).json()) as {content: null | string}).content
    const byHand = '<?php // E2E added by hand'
    const edited = paragraph('E2E edited over FTP')

    mkdirSync(join(projectDir, 'routes'), {recursive: true})
    writeFileSync(routeFile, ftpRoute(`E2eChildFtp${stamp}`))
    const routePush = await runCli(['route', 'push'])
    expect(routePush.exitCode, output(routePush)).toBe(0)

    try {
      writeTemplate(projectDir, 'templates', 'single', paragraph('E2E server edits v1'))
      const first = await runCli(['theme', 'child', 'push'])
      expect(first.exitCode, output(first)).toBe(0)

      await upload('functions.php', byHand)
      const added = await runCli(['theme', 'child', 'push', '--yes'])
      expect(added.exitCode).not.toBe(0)
      expect(output(added)).toContain('functions.php (added)')
      expect(await onServer('functions.php')).toBe(byHand)

      await upload('templates/single.html', edited)
      writeTemplate(projectDir, 'templates', 'single', paragraph('E2E server edits v2'))
      const both = await runCli(['theme', 'child', 'push', '--yes'])
      expect(both.exitCode).not.toBe(0)
      expect(output(both)).toContain('functions.php (added), templates/single.html (edited)')
      expect(await onServer('functions.php')).toBe(byHand)
      expect(await onServer('templates/single.html')).toBe(edited)

      const diff = await runCli(['theme', 'child', 'diff'])
      expect(diff.exitCode, output(diff)).toBe(1)
      expect(diff.stdout).toContain('functions.php')
      const fullDiff = await runCli(['diff', '--only', 'template'])
      expect(fullDiff.stdout).toContain('functions.php')
      const dryRun = await runCli(['theme', 'child', 'push', '--dry-run'])
      expect(dryRun.exitCode, output(dryRun)).toBe(0)
      expect(output(dryRun)).toContain('functions.php (added)')

      const overwrite = await runCli(['theme', 'child', 'push', '--yes', '--overwrite'])
      expect(overwrite.exitCode, output(overwrite)).toBe(0)
      expect(await onServer('functions.php')).toBeNull()
      expect(await onServer('templates/single.html')).toContain('E2E server edits v2')

      const rollback = await runCli(['theme', 'child', 'rollback', '--yes'])
      expect(rollback.exitCode, output(rollback)).toBe(0)
      expect(await onServer('functions.php')).toBe(byHand)
      expect(await onServer('templates/single.html')).toBe(edited)

      // Still not Loopress's: the next push stops on them again.
      const again = await runCli(['theme', 'child', 'push', '--yes'])
      expect(again.exitCode).not.toBe(0)
      expect(output(again)).toContain('functions.php (added)')
    } finally {
      rmSync(routeFile)
      await runCli(['route', 'push', '--yes'])
    }
  })

  test('rollback repairs a site its child theme broke with a PHP fatal error', async ({projectDir, request, requestUtils, runCli, wp}) => {
    // Room for the cleanup to wait out the fatal error.
    test.setTimeout(test.info().timeout + 70_000)
    const stamp = Date.now()
    const routeFile = join(projectDir, 'routes', `e2e-child-fatal-${stamp}.php`)
    mkdirSync(join(projectDir, 'routes'), {recursive: true})
    writeFileSync(routeFile, ftpRoute(`E2eChildFatal${stamp}`))
    const routePush = await runCli(['route', 'push'])
    expect(routePush.exitCode, output(routePush)).toBe(0)

    try {
      for (const version of ['v1', 'v2']) {
        writeTemplate(projectDir, 'templates', 'single', paragraph(`E2E fatal ${version}`))
        const push = await runCli(['theme', 'child', 'push', '--yes'])
        expect(push.exitCode, output(push)).toBe(0)
      }

      await requestUtils.activateTheme(CHILD_THEME)
      // Ends by itself after a minute: a failure here must not leave the site down for the next specs.
      const fatal = `<?php if (time() < ${Math.floor(stamp / 1000) + 60}) { loopress_e2e_missing_function(); }`
      const upload = await request.post(`${wp.url}/wp-json/loopress-api/v1/e2e-child-fatal-${stamp}`, {
        data: {content: fatal, path: 'functions.php'},
        headers: {Authorization: authHeader(wp)},
      })
      expect(upload.status(), await upload.text()).toBe(200)
      expect((await request.get(`${wp.url}/`)).status()).toBe(500)

      const skip = {'X-Loopress-Skip-Child-Theme': '1'}
      const statusOf = async (path: string) => (await request.get(`${wp.url}${path}`, {headers: skip})).status()
      // The routes the rollback uses answer, and still refuse an anonymous visitor. No other does.
      expect(await statusOf('/wp-json/loopress/v1/child-theme')).toBe(401)
      expect(await statusOf('/?rest_route=/loopress/v1/child-theme')).toBe(401)
      expect(await statusOf('/wp-json/loopress/v1/menus')).toBe(500)
      expect(await statusOf('/wp-login.php?rest_route=/loopress/v1/child-theme')).toBe(500)

      const doctor = await runCli(['doctor'])
      expect(doctor.exitCode).toBe(1)
      expect(output(doctor)).toContain('PHP fatal error')
      expect(output(doctor)).toContain('lps theme child rollback')

      const rollback = await runCli(['theme', 'child', 'rollback', '--yes', '--overwrite'])
      expect(rollback.exitCode, output(rollback)).toBe(0)
      expect(output(rollback)).toContain('Going on without loading the child theme')
      expect(Date.now() - stamp, 'the rollback must run while the site is still down').toBeLessThan(60_000)
      expect((await request.get(`${wp.url}/`)).status()).toBe(200)
      const list = await runCli(['theme', 'child', 'list', '--json'])
      expect(JSON.parse(list.stdout)).toMatchObject({active: true, templates: ['single']})
    } finally {
      // After a failure the site can still be down, and the cleanup goes through its REST API.
      await expect.poll(async () => (await request.get(`${wp.url}/`)).status(), {timeout: 70_000}).toBeLessThan(500)
      rmSync(routeFile)
      await runCli(['route', 'push', '--yes'])
    }
  })

  // Same selector as the parent's own: only the order decides. Twenty Twenty-Five loads an `a` rule
  // setting text-underline-offset on the front (style.css) and in the editor (editor-style.css).
  test("the project's CSS wins over the parent's at equal specificity, on the front and in the editor, loaded once", async ({
    page,
    projectDir,
    requestUtils,
    runCli,
    wp,
  }) => {
    await requestUtils.activateTheme('twentytwentyfive')
    mkdirSync(join(projectDir, 'theme', 'css'), {recursive: true})
    writeFileSync(join(projectDir, 'theme', 'css', 'style.css'), 'a { text-underline-offset: 7px }\n')
    const push = await runCli(['theme', 'child', 'push', '--yes'])
    expect(push.exitCode, output(push)).toBe(0)
    await requestUtils.activateTheme('twentytwentyfive-loopress')

    const linkOffset = (root: Element) => {
      const link = root.ownerDocument.createElement('a')
      link.href = '#e2e'
      root.append(link)
      return root.ownerDocument.defaultView!.getComputedStyle(link).textUnderlineOffset
    }
    // Stylesheet text, inline or linked, holding the project's rule.
    const copies = (root: Element) => {
      const sheets = [...root.ownerDocument.styleSheets]
      return sheets.filter((sheet) => [...sheet.cssRules].some((rule) => rule.cssText.includes('text-underline-offset: 7px'))).length
    }

    await page.goto(`${wp.url}/`)
    expect(await page.locator('body').evaluate(linkOffset)).toBe('7px')
    expect(await page.locator('body').evaluate(copies)).toBe(1)

    await page.goto(`${wp.url}/wp-admin/post-new.php`)
    const canvas = page.frameLocator('iframe[name="editor-canvas"]').locator('.editor-styles-wrapper')
    await expect.poll(() => canvas.evaluate(linkOffset)).toBe('7px')
    expect(await canvas.evaluate(copies)).toBe(1)
  })
})
