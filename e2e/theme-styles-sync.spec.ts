import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test, unwrap} from './helpers/environment.js'
import {authHeader, uniqueSlug} from './helpers/rest.js'

const BLOCK_THEME = 'twentytwentyfour'

function classicThemeRoute(slug: string): string {
  return `<?php

declare(strict_types=1);

final class ${slug.replaceAll('-', '_')}
{
    private const DIR = WP_CONTENT_DIR . '/themes/${slug}';

    public function post(): array
    {
        wp_mkdir_p(self::DIR);
        file_put_contents(self::DIR . '/style.css', "/*\\nTheme Name: E2E classic\\nVersion: 1.0\\n*/\\n");
        file_put_contents(self::DIR . '/index.php', "<?php\\n");
        wp_clean_themes_cache();

        return ['written' => true];
    }

    public function delete(): array
    {
        array_map('unlink', glob(self::DIR . '/*') ?: []);
        rmdir(self::DIR);
        wp_clean_themes_cache();

        return ['removed' => true];
    }
}
`
}

// Twenty Twenty-Four ships with WordPress core and is a block theme (Full Site Editing), so it's
// always available on the shared e2e instance without installing anything extra. Whatever theme
// was active before this file ran is restored afterward, other spec files (and manual runs
// against a persistent instance) never see their active theme changed.
test.describe('theme style sync (block theme)', () => {
  let previousActiveTheme: string

  test.beforeAll(async ({requestUtils}) => {
    const themes = await requestUtils.rest<Array<{status: string; stylesheet: string}>>({path: '/wp/v2/themes'})
    previousActiveTheme = themes.find((theme) => theme.status === 'active')!.stylesheet

    await requestUtils.activateTheme(BLOCK_THEME)
    // A prior run (or a prior spec file sharing this instance) may have left Global Styles
    // customizations behind; start from a clean slate so this file's assertions are about what
    // it itself pushed, not leftover state.
    await requestUtils.resetThemeGlobalStyles()
  })

  test.afterAll(async ({requestUtils}) => {
    await requestUtils.activateTheme(previousActiveTheme)
  })

  // A fresh WordPress ships block themes only, and no REST endpoint uploads a theme: a route of this
  // run writes a classic one (POST) and removes it (DELETE).
  test('classic theme active: the command fails clearly instead of syncing nothing silently', async ({projectDir, request, requestUtils, runCli, wp}) => {
    const slug = uniqueSlug('e2e-classic-')
    const route = `${wp.url}/wp-json/loopress-api/v1/${slug}`
    const headers = {Authorization: authHeader(wp)}
    mkdirSync(join(projectDir, 'routes'), {recursive: true})
    writeFileSync(join(projectDir, 'routes', `${slug}.php`), classicThemeRoute(slug))
    const push = await runCli(['route', 'push'])
    expect(push.exitCode, push.stderr).toBe(0)

    try {
      expect((await request.post(route, {headers})).status()).toBe(200)
      await requestUtils.activateTheme(slug)

      const result = await runCli(['theme', 'style', 'pull'])
      expect(result.exitCode).not.toBe(0)
      expect(unwrap(result.stderr)).toContain('classic theme')
    } finally {
      // The fixture theme and its route go even when the block theme cannot be restored. Soft
      // assertions, so that a cleanup failure does not hide the test's own.
      try {
        await requestUtils.activateTheme(BLOCK_THEME)
      } finally {
        const deleted = await request.delete(route, {headers})
        const removed = await runCli(['route', 'rm', slug, '--yes'])
        expect.soft(deleted.status()).toBe(200)
        expect.soft(removed.exitCode, removed.stderr).toBe(0)
      }
    }
  })

  test('pulls a color set via the REST API, then a locally edited color pushes back and reads live', async ({
    projectDir,
    request,
    requestUtils,
    runCli,
    wp,
  }) => {
    const stylesPostId = await requestUtils.getCurrentThemeGlobalStylesPostId()
    expect(stylesPostId).toBeTruthy()

    const firstColor = `#${Date.now().toString(16).slice(-6)}`
    const putResponse = await request.post(`${wp.url}/wp-json/wp/v2/global-styles/${stylesPostId}`, {
      data: {settings: {}, styles: {color: {background: firstColor}}},
      headers: {Authorization: authHeader(wp)},
    })
    expect(putResponse.ok()).toBe(true)

    const pullResult = await runCli(['theme', 'style', 'pull'])
    expect(pullResult.exitCode).toBe(0)

    const file = join(projectDir, 'theme', `${BLOCK_THEME}-global-styles.json`)
    expect(existsSync(file)).toBe(true)
    const pulled = JSON.parse(readFileSync(file, 'utf8')) as {settings: Record<string, unknown>; styles: {color?: {background?: string}}}
    expect(pulled.styles.color?.background).toBe(firstColor)

    const secondColor = `#${(Date.now() + 1).toString(16).slice(-6)}`
    mkdirSync(join(projectDir, 'theme'), {recursive: true})
    writeFileSync(file, JSON.stringify({settings: pulled.settings, styles: {color: {background: secondColor}}}))

    const pushResult = await runCli(['theme', 'style', 'push'])
    expect(pushResult.exitCode).toBe(0)

    const liveResponse = await request.get(`${wp.url}/wp-json/wp/v2/global-styles/${stylesPostId}`, {
      headers: {Authorization: authHeader(wp)},
    })
    expect(liveResponse.ok()).toBe(true)
    const live = (await liveResponse.json()) as {styles: {color?: {background?: string}}}
    expect(live.styles.color?.background).toBe(secondColor)
  })

  // WordPress keys a preset list by origin (`palette: {custom: [...]}`) and expands
  // `var:preset|color|base` on save: a file written the theme.json way must still read as in sync.
  test('a hand-written file reads as in sync right after its push', async ({projectDir, runCli}) => {
    mkdirSync(join(projectDir, 'theme'), {recursive: true})
    writeFileSync(
      join(projectDir, 'theme', `${BLOCK_THEME}-global-styles.json`),
      JSON.stringify({
        settings: {color: {palette: [{color: '#FBF6EE', name: 'Cream', slug: 'cream'}]}},
        styles: {color: {background: 'var:preset|color|cream'}},
      }),
    )
    expect((await runCli(['theme', 'style', 'push', '--overwrite'])).exitCode).toBe(0)

    const diffResult = await runCli(['theme', 'style', 'diff'])
    expect(diffResult.exitCode, diffResult.stdout + diffResult.stderr).toBe(0)
    expect(diffResult.stdout).toContain('in sync')
  })

  test('a dry run on a site never customized does not announce a creation', async ({requestUtils, runCli}) => {
    await requestUtils.resetThemeGlobalStyles()
    expect((await runCli(['theme', 'style', 'pull'])).exitCode).toBe(0)

    const dryRun = await runCli(['theme', 'style', 'push', '--dry-run'])

    expect(dryRun.exitCode, dryRun.stdout + dryRun.stderr).toBe(0)
    expect(dryRun.stdout).toContain(`unchanged: ${BLOCK_THEME}`)
    expect(dryRun.stdout).not.toContain('created')
  })

  test('theme style diff reports no drift right after a pull', async ({runCli}) => {
    const pullResult = await runCli(['theme', 'style', 'pull'])
    expect(pullResult.exitCode).toBe(0)

    const diffResult = await runCli(['theme', 'style', 'diff'])
    expect(diffResult.exitCode).toBe(0)
    expect(diffResult.stdout).toContain('in sync')
  })
})
