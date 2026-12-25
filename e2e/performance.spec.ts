import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'
import {restPut, uniqueSlug} from './helpers/rest.js'

test('lps performance names the repo file and the repeated query of a pushed route', async ({projectDir, request, runCli, wp}) => {
  const slug = uniqueSlug('looped')
  const className = slug.replaceAll('-', '_')
  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  writeFileSync(
    join(projectDir, 'routes', `${slug}.php`),
    `<?php\ndeclare(strict_types=1);\n\nuse Loopress\\Api\\Attribute\\Permission;\n\nfinal class ${className}\n{\n` +
      `    #[Permission(public: true)]\n    public function get(WP_REST_Request $request): array\n    {\n` +
      `        global $wpdb;\n        for ($i = 0; $i < 20; $i++) {\n            $wpdb->get_var($wpdb->prepare("SELECT %d AS ${className}", $i));\n        }\n` +
      `        return ['ok' => true];\n    }\n}\n`,
  )
  const push = await runCli(['route', 'push'])
  expect(push.exitCode, push.stderr).toBe(0)

  // Every request is slow then, whatever this machine's speed.
  expect((await restPut(request, wp, 'loopress/v1/logs/threshold', {threshold: 0})).status()).toBe(200)
  try {
    expect((await request.get(`${wp.url}/wp-json/loopress-api/v1/${slug}`)).status()).toBe(200)
  } finally {
    await restPut(request, wp, 'loopress/v1/logs/threshold', {threshold: 500})
  }

  const performance = await runCli(['performance', '--endpoint', slug, '--since', 'push', '--json'])

  expect(performance.exitCode, performance.stderr + performance.stdout).toBe(0)
  const result = JSON.parse(performance.stdout) as {
    code: Array<{file: string; key: string; line: number}>
    endpoints: Array<{key: string}>
    queries: Array<{count: number; query: string}>
  }
  // The path goes through the logs' redaction, which here masks "loopress", the database password.
  expect(result.endpoints.map(({key}) => key), performance.stdout).toEqual([expect.stringMatching(new RegExp(`^rest GET /.+-api/v1/${slug}$`))])
  expect(result.code.find(({key}) => key === `route ${className}::get`)).toMatchObject({file: `routes/${slug}.php`, line: expect.any(Number)})
  expect(result.queries.find(({query}) => query.includes(className))?.count).toBe(20)
})
