import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {stripVTControlCharacters} from 'node:util'

import {expect, test} from './helpers/environment.js'

const ROUTE = [
  '<?php',
  '',
  'declare(strict_types=1);',
  '',
  'final class Hello',
  '{',
  "    public function get(WP_REST_Request $request): array",
  '    {',
  "        return ['ok' => true];",
  '    }',
  '}',
  '',
].join('\n')

test('route.namespace in loopress.json is pushed, diffed, validated and pulled', async ({projectDir, request, runCli, wp}) => {
  const auth = {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`}
  const namespace = async () => (await (await request.get(`${wp.url}/wp-json/loopress/v1/api-namespace`, {headers: auth})).json()).namespace
  const setConfig = (value: unknown) => writeFileSync(join(projectDir, 'loopress.json'), JSON.stringify({route: value}))

  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  writeFileSync(join(projectDir, 'routes', 'hello.php'), ROUTE)

  const before = await namespace()

  try {
    // Refused before any write: the site keeps its namespace.
    setConfig({namespace: 'loopress/v1'})
    const refused = await runCli(['route', 'push'])
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stderr).toContain('route.namespace')
    expect(await namespace()).toBe(before)
    expect((await runCli(['validate'])).exitCode).not.toBe(0)

    // WordPress core's namespace: refused by the CLI, and by the plugin for any namespace
    // already registered on the site by core or another plugin.
    setConfig({namespace: 'wp/v2'})
    expect((await runCli(['route', 'push'])).exitCode).not.toBe(0)
    expect(await namespace()).toBe(before)
    const taken = await request.put(`${wp.url}/wp-json/loopress/v1/api-namespace`, {data: {namespace: 'wp-block-editor/v1'}, headers: auth})
    expect(taken.status()).toBe(400)
    expect(await namespace()).toBe(before)

    // Pushed before the routes: the route answers under the new namespace.
    setConfig({namespace: 'e2e-api/v2'})
    const pushed = await runCli(['route', 'push'])
    expect(pushed.exitCode, pushed.stderr).toBe(0)
    expect(await namespace()).toBe('e2e-api/v2')
    const route = await request.get(`${wp.url}/wp-json/e2e-api/v2/hello`, {headers: auth})
    expect(route.status()).toBe(200)

    // In sync, then drifting when loopress.json changes. The route files of other specs may be on
    // the shared site, so only the namespace resource is looked at.
    const namespaceDrift = async () => {
      const {stdout} = await runCli(['route', 'diff', '--json'])
      return (JSON.parse(stdout) as {resources: Record<string, {changed: unknown[]}>}).resources['api-namespace']?.changed.length
    }

    expect(await namespaceDrift()).toBe(0)
    setConfig({namespace: 'e2e-other/v3'})
    expect(await namespaceDrift()).toBe(1)

    // Pull brings the site's value back.
    const pulled = await runCli(['route', 'pull'])
    expect(pulled.exitCode, pulled.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(projectDir, 'loopress.json'), 'utf8')).route.namespace).toBe('e2e-api/v2')
  } finally {
    // Leave the shared site as found, even when an assertion above failed.
    setConfig({namespace: before})
    await runCli(['route', 'push'])
  }
})

test('a ".vN" file name serves a second version of a route next to the first', async ({projectDir, request, runCli, wp}) => {
  const auth = {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`}
  const route = (className: string, version: number) =>
    `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${className}\n{\n    public function get(): array\n    {\n        return ['version' => ${version}];\n    }\n}\n`
  const answer = async (namespace: string) =>
    (await request.get(`${wp.url}/wp-json/${namespace}/versioned/42`, {headers: auth})).json()
  const site = (await (await request.get(`${wp.url}/wp-json/loopress/v1/api-namespace`, {headers: auth})).json()) as {namespace: string}

  mkdirSync(join(projectDir, 'routes', 'versioned'), {recursive: true})
  writeFileSync(join(projectDir, 'routes', 'versioned', '[id].php'), route('VersionedFirst', 1))
  writeFileSync(join(projectDir, 'routes', 'versioned', '[id].v2.php'), route('VersionedSecond', 2))

  try {
    const pushed = await runCli(['route', 'push'])
    expect(pushed.exitCode, pushed.stderr).toBe(0)
    expect(await answer('loopress-api/v1')).toEqual({version: 1})
    expect(await answer('loopress-api/v2')).toEqual({version: 2})

    // A changed file is pushed again: loopress-api/v2 is registered, but by Loopress itself.
    writeFileSync(join(projectDir, 'routes', 'versioned', '[id].v2.php'), route('VersionedSecond', 3))
    const again = await runCli(['route', 'push'])
    expect(again.exitCode, again.stderr).toBe(0)
    expect(await answer('loopress-api/v2')).toEqual({version: 3})

    // Moving route.namespace to v2 would put both files on the same URL: refused, unless one is pruned.
    const merged = await request.put(`${wp.url}/wp-json/loopress/v1/api-namespace`, {data: {namespace: 'loopress-api/v2'}, headers: auth})
    expect(merged.status()).toBe(400)
    expect(((await merged.json()) as {error: string}).error).toContain('resolve to the same route')

    // ".v1" is the version of route.namespace: the same route as the file without a suffix.
    writeFileSync(join(projectDir, 'routes', 'versioned', '[id].v1.php'), route('VersionedTwin', 1))
    const twin = await runCli(['route', 'push'])
    expect(twin.exitCode).not.toBe(0)
    // The CLI wraps its error over several lines.
    expect(stripVTControlCharacters(`${twin.stdout}${twin.stderr}`).replaceAll(/[\s›]+/gu, ' ')).toContain('resolve to the same route')
  } finally {
    await runCli(['route', 'rm', 'versioned/[id]', '--yes'])
    await runCli(['route', 'rm', 'versioned/[id].v2', '--yes'])
    await request.put(`${wp.url}/wp-json/loopress/v1/api-namespace`, {data: {namespace: site.namespace}, headers: auth})
  }
})
