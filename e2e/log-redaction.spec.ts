import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'
import {restGet, uniqueSlug} from './helpers/rest.js'

test('a token and an email a route writes to the log never leave the site', async ({projectDir, request, runCli, wp}) => {
  const slug = uniqueSlug('leaky')
  // Built from pieces: secret scanning would block a whole token.
  const token = ['sk', 'live', 'a1B2'.repeat(6)].join('_')
  const email = `${slug}@example.test`
  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  writeFileSync(
    join(projectDir, 'routes', `${slug}.php`),
    `<?php\ndeclare(strict_types=1);\n\nuse Loopress\\Api\\Attribute\\Permission;\n\nfinal class ${slug.replaceAll('-', '_')}\n{\n` +
      `    #[Permission(public: true)]\n    public function get(WP_REST_Request $request): array\n    {\n` +
      // To debug.log, whatever the site's WP_DEBUG_LOG says.
      `        error_log("${slug} paid with ${token} by ${email}\\n", 3, WP_CONTENT_DIR . '/debug.log');\n` +
      `        return ['ok' => true];\n    }\n}\n`,
  )
  const push = await runCli(['route', 'push'])
  expect(push.exitCode, push.stderr).toBe(0)
  expect((await request.get(`${wp.url}/wp-json/loopress-api/v1/${slug}`)).status()).toBe(200)

  const response = await restGet(request, wp, 'loopress/v1/logs?source=debug')
  expect(response.status()).toBe(200)
  const body = await response.text()
  expect(body).toContain(`${slug} paid with [redacted: stripe-access-token] by [redacted: email]`)
  expect(body).not.toContain(token)
  expect(body).not.toContain(email)
})
