import {mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {join, relative} from 'node:path'

import {expect, test} from './helpers/environment.js'
import {authHeader, restPut} from './helpers/rest.js'

// The site's libraries (wp-content/loopress/vendor/) share PHP's class names with every other
// plugin, and the first autoloader that answers wins. The fixture under
// fixtures/library-collisions/ bundles a Guzzle 6 client unprefixed and registers its Composer
// autoloader after Loopress, in front of it: `lps composer push` and `lps doctor` must warn,
// naming the plugin and both versions, and still succeed.

const SLUG = 'loopress-e2e-guzzle6'
const FIXTURE_DIR = join(import.meta.dirname, 'fixtures', 'library-collisions', SLUG)
const WARNING = String.raw`GuzzleHttp\Client is served by plugin "Loopress e2e fixture, Guzzle 6" (6.5.8, wp-content/plugins/${SLUG}/vendor/guzzlehttp/guzzle/src/Client.php)`

function fixtureFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {}
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) Object.assign(files, fixtureFiles(path))
    else files[relative(FIXTURE_DIR, path)] = readFileSync(path, 'utf8')
  }

  return files
}

// No REST endpoint uploads a plugin: a route of this run writes the fixture to wp-content/plugins/
// (POST), reports which file serves GuzzleHttp\Client (GET), and removes the fixture with the
// site libraries (DELETE).
function fixtureRoute(className: string): string {
  return `<?php

declare(strict_types=1);

final class ${className}
{
    public function get(WP_REST_Request $request): array
    {
        return ['client' => (new \\ReflectionClass(\\GuzzleHttp\\Client::class))->getFileName()];
    }

    public function post(WP_REST_Request $request): array
    {
        $root = WP_PLUGIN_DIR . '/${SLUG}/';
        foreach ((array) $request->get_param('files') as $path => $source) {
            if (!is_string($path) || !is_string($source) || preg_match('#^[a-z0-9_./-]+$#i', $path) !== 1 || str_contains($path, '..')) {
                continue;
            }
            wp_mkdir_p(dirname($root . $path));
            file_put_contents($root . $path, $source);
        }

        return ['written' => true];
    }

    public function delete(WP_REST_Request $request): array
    {
        foreach ([WP_PLUGIN_DIR . '/${SLUG}', WP_CONTENT_DIR . '/loopress/composer.json', WP_CONTENT_DIR . '/loopress/composer.lock', WP_CONTENT_DIR . '/loopress/vendor'] as $path) {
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

test('composer push and doctor warn when another plugin serves a library of composer.json', async ({projectDir, request, runCli, wp}) => {
  test.setTimeout(240_000)
  const stamp = Date.now()
  const routeName = `e2e-library-collisions-${stamp}`
  const routesDir = join(projectDir, 'routes')
  const route = `${wp.url}/wp-json/loopress-api/v1/${routeName}`
  const headers = {Authorization: authHeader(wp)}
  mkdirSync(routesDir, {recursive: true})
  writeFileSync(join(routesDir, `${routeName}.php`), fixtureRoute(`E2eLibraryCollisions${stamp}`))
  const routePush = await runCli(['route', 'push'])
  expect(routePush.exitCode, routePush.stderr).toBe(0)

  try {
    writeFileSync(join(projectDir, 'composer.json'), JSON.stringify({name: 'loopress/e2e-library-collisions', require: {'guzzlehttp/guzzle': '^7.9'}}))
    rmSync(join(projectDir, 'composer.lock'), {force: true})
    const alone = await runCli(['composer', 'push', '--yes'])
    expect(alone.exitCode, alone.stderr).toBe(0)
    expect(alone.stdout + alone.stderr).not.toContain(String.raw`GuzzleHttp\Client is served by`)

    const installed = await request.post(route, {data: {files: fixtureFiles(FIXTURE_DIR)}, headers})
    expect(installed.status(), await installed.text()).toBe(200)
    const activation = await restPut(request, wp, `wp/v2/plugins/${SLUG}/${SLUG}`, {status: 'active'})
    expect(activation.ok(), await activation.text()).toBe(true)

    // The collision is real: the developer's code gets the other plugin's Guzzle 6.
    const served = (await (await request.get(route, {headers})).json()) as {client: string}
    expect(served.client).toContain(`/plugins/${SLUG}/vendor/`)

    const push = await runCli(['composer', 'push', '--yes'])
    expect(push.exitCode, push.stderr).toBe(0)
    expect(push.stdout + push.stderr).toMatch(/guzzlehttp\/guzzle 7\.\d+\.\d+: /u)
    expect(push.stdout + push.stderr).toContain(WARNING)

    const doctor = await runCli(['doctor'])
    expect(doctor.exitCode, doctor.stdout).toBe(0)
    expect(doctor.stdout).toContain('! Composer libraries served by their own copy')
    expect(doctor.stdout).toContain(WARNING)

    // Gone with the other plugin.
    expect((await restPut(request, wp, `wp/v2/plugins/${SLUG}/${SLUG}`, {status: 'inactive'})).ok()).toBe(true)
    const after = await runCli(['doctor'])
    expect(after.stdout).toContain('✓ Composer libraries served by their own copy')
  } finally {
    await restPut(request, wp, `wp/v2/plugins/${SLUG}/${SLUG}`, {status: 'inactive'})
    await request.delete(route, {headers})
    rmSync(join(routesDir, `${routeName}.php`))
    await runCli(['route', 'push', '--yes'])
  }
})
