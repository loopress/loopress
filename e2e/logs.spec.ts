import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'
import {uniqueSlug} from './helpers/rest.js'

test('lps logs shows what a pushed route logged since the push', async ({projectDir, request, runCli, wp}) => {
  const slug = uniqueSlug('logged')
  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  writeFileSync(
    join(projectDir, 'routes', `${slug}.php`),
    `<?php\ndeclare(strict_types=1);\n\nuse Loopress\\Api\\Attribute\\Permission;\n\nfinal class ${slug.replaceAll('-', '_')}\n{\n` +
      `    #[Permission(public: true)]\n    public function get(WP_REST_Request $request): array\n    {\n` +
      // Dated as PHP dates its own log, and to debug.log whatever the site's error_log is.
      `        error_log('[' . gmdate('d-M-Y H:i:s') . " UTC] ${slug} failed\\nsecond line\\n", 3, WP_CONTENT_DIR . '/debug.log');\n` +
      `        return ['ok' => true];\n    }\n}\n`,
  )
  const push = await runCli(['route', 'push'])
  expect(push.exitCode, push.stderr).toBe(0)
  expect((await request.get(`${wp.url}/wp-json/loopress-api/v1/${slug}`)).status()).toBe(200)

  const logs = await runCli(['logs', '--source', 'debug', '--since', 'push', '--grep', slug, '--json'])

  expect(logs.exitCode, logs.stderr + logs.stdout).toBe(0)
  const {lines} = JSON.parse(logs.stdout) as {lines: string[]}
  expect(lines, logs.stdout).toHaveLength(2)
  expect(lines[0]).toContain(`${slug} failed`)
  expect(lines[1]).toBe('second line')
})
