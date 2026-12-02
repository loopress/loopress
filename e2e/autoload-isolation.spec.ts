import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'
import {authHeader, restGet, restPut} from './helpers/rest.js'

// Loopress' bundled libraries are prefixed (LoopressVendor\), so another plugin's unprefixed copy
// of the same library can neither replace them nor be replaced by them. Each fixture plugin under
// fixtures/autoload-isolation/ is a collision seen on a real site before the prefixing: psr/container
// 1.0 took the site down (front 500), react/promise 2.x failed every Composer push, and another
// plugin's \Sentry\init() took over Loopress' crash reporting hub. Every other plugin is
// deactivated first: one more plugin built with Composer (WPForms on a test site) declares the
// shared Composer classes and masks a mistake that only shows when Loopress is alone.

const FIXTURES = ['loopress-e2e-psr-container', 'loopress-e2e-react-promise', 'loopress-e2e-sentry']
const FIXTURE_DIR = join(import.meta.dirname, 'fixtures', 'autoload-isolation')
const LOOPRESS = /^loopress(?:-full|-light)?\//

// No REST endpoint uploads a plugin, so a route of this run writes the fixtures to
// wp-content/plugins/ (POST) and removes them with the site libraries they read (DELETE).
function installerRoute(className: string): string {
  return `<?php

declare(strict_types=1);

final class ${className}
{
    public function post(WP_REST_Request $request): array
    {
        $written = [];
        foreach ((array) $request->get_param('plugins') as $slug => $source) {
            if (!is_string($slug) || !is_string($source) || preg_match('/^loopress-e2e-[a-z-]+$/', $slug) !== 1) {
                continue;
            }
            wp_mkdir_p(WP_PLUGIN_DIR . '/' . $slug);
            file_put_contents(WP_PLUGIN_DIR . '/' . $slug . '/' . $slug . '.php', $source);
            $written[] = $slug;
        }

        return ['written' => $written];
    }

    public function delete(WP_REST_Request $request): array
    {
        $paths = [WP_CONTENT_DIR . '/loopress/composer.json', WP_CONTENT_DIR . '/loopress/composer.lock', WP_CONTENT_DIR . '/loopress/vendor'];
        foreach (glob(WP_PLUGIN_DIR . '/loopress-e2e-*') ?: [] as $dir) {
            $paths[] = $dir;
        }
        foreach ($paths as $path) {
            self::remove($path);
        }

        return ['removed' => true];
    }

    private static function remove(string $path): void
    {
        if (is_dir($path) && !is_link($path)) {
            foreach (scandir($path) ?: [] as $entry) {
                if ($entry !== '.' && $entry !== '..') {
                    self::remove($path . '/' . $entry);
                }
            }
            rmdir($path);
        } elseif (file_exists($path) || is_link($path)) {
            unlink($path);
        }
    }
}
`
}

test('another plugin with its own psr/container 1.0, react/promise 2.11 or Sentry 4 breaks nothing in Loopress', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  test.setTimeout(240_000)
  const stamp = Date.now()
  const routeName = `e2e-autoload-fixtures-${stamp}`
  const routesDir = join(projectDir, 'routes')
  mkdirSync(routesDir, {recursive: true})
  writeFileSync(join(routesDir, `${routeName}.php`), installerRoute(`E2eAutoloadFixtures${stamp}`))
  const routePush = await runCli(['route', 'push'])
  expect(routePush.exitCode, routePush.stderr).toBe(0)

  const installed = await request.post(`${wp.url}/wp-json/loopress-api/v1/${routeName}`, {
    data: {plugins: Object.fromEntries(FIXTURES.map((slug) => [slug, readFileSync(join(FIXTURE_DIR, `${slug}.php`), 'utf8')]))},
    headers: {Authorization: authHeader(wp)},
  })
  expect(installed.status(), await installed.text()).toBe(200)

  const active = ((await (await restGet(request, wp, 'wp/v2/plugins?status=active')).json()) as Array<{plugin: string}>)
    .map((p) => p.plugin)
    .filter((plugin) => !LOOPRESS.test(plugin))
  const consent = ((await (await restGet(request, wp, 'loopress/v1/sentry/consent')).json()) as {enabled: boolean | null}).enabled

  try {
    for (const plugin of active) {
      expect((await restPut(request, wp, `wp/v2/plugins/${plugin}`, {status: 'inactive'})).ok(), plugin).toBe(true)
    }

    // The other plugins' libraries, real and unprefixed, from Packagist: they read them from the
    // site's vendor/ at include time. Pushed before they are active, as a site would have them.
    writeFileSync(
      join(projectDir, 'composer.json'),
      JSON.stringify({name: 'loopress/e2e-autoload-isolation', require: {'react/promise': '~2.11.0', 'sentry/sentry': '^4.0'}}),
    )
    rmSync(join(projectDir, 'composer.lock'), {force: true})
    const first = await runCli(['composer', 'push', '--yes'])
    expect(first.exitCode, first.stderr).toBe(0)

    expect((await restPut(request, wp, 'loopress/v1/sentry/consent', {enabled: true})).ok()).toBe(true)
    for (const slug of FIXTURES) {
      const activation = await restPut(request, wp, `wp/v2/plugins/${slug}/${slug}`, {status: 'active'})
      expect(activation.ok(), `${slug}: ${await activation.text()}`).toBe(true)
    }

    expect((await request.get(`${wp.url}/`)).status()).toBe(200)
    expect((await restGet(request, wp, 'loopress/v1/capabilities')).status()).toBe(200)

    // Composer runs in process, next to react/promise 2.11 already declared by another plugin.
    writeFileSync(
      join(projectDir, 'composer.json'),
      JSON.stringify({
        name: 'loopress/e2e-autoload-isolation',
        require: {'psr/clock': '^1.0', 'react/promise': '~2.11.0', 'sentry/sentry': '^4.0'},
      }),
    )
    const second = await runCli(['composer', 'push', '--yes'])
    expect(second.exitCode, second.stderr).toBe(0)
    const libraries = (await (await restGet(request, wp, 'loopress/v1/composer/installed')).json()) as Array<{name: string}>
    expect(libraries.map((pkg) => pkg.name)).toContain('psr/clock')

    // Two hubs: the other plugin's init, after Loopress', no longer replaces Loopress' client.
    const hubs = (await (await restGet(request, wp, 'loopress-e2e/v1/sentry-hubs')).json()) as {loopress: null | string; other: null | string}
    expect(hubs.other).toBe('http://fixturekey@127.0.0.1:9/444')
    expect(hubs.loopress).toContain('.ingest.de.sentry.io/')
  } finally {
    for (const slug of FIXTURES) {
      await restPut(request, wp, `wp/v2/plugins/${slug}/${slug}`, {status: 'inactive'})
    }
    await request.delete(`${wp.url}/wp-json/loopress-api/v1/${routeName}`, {
      headers: {Authorization: authHeader(wp)},
    })
    await restPut(request, wp, 'loopress/v1/sentry/consent', {enabled: consent === true})
    for (const plugin of active) {
      await restPut(request, wp, `wp/v2/plugins/${plugin}`, {status: 'active'})
    }
    rmSync(join(routesDir, `${routeName}.php`))
    await runCli(['route', 'push', '--yes'])
  }
})
