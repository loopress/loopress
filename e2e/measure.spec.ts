import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'
import {uniqueSlug} from './helpers/rest.js'

type MeasureJson = {ok: boolean; summary: {code: Array<{label: string; queries: number}>; queries?: {median: number}; source: string}}

// `repeat` queries, none cached.
const route = (slug: string, repeat: number) =>
  `<?php\ndeclare(strict_types=1);\n\nuse Loopress\\Api\\Attribute\\Permission;\n\nfinal class ${slug.replaceAll('-', '_')}\n{\n` +
  `    #[Permission(public: true)]\n    public function get(WP_REST_Request $request): array\n    {\n        global $wpdb;\n` +
  `        for ($i = 0; $i < ${repeat}; $i++) {\n            $wpdb->get_var("SELECT {$i}");\n        }\n        return ['ok' => true];\n    }\n}\n`

test('measure shows fewer queries once a query in a loop is fixed and pushed', async ({projectDir, runCli}) => {
  const slug = uniqueSlug('measured')
  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  const measure = async (repeat: number) => {
    writeFileSync(join(projectDir, 'routes', `${slug}.php`), route(slug, repeat))
    const push = await runCli(['route', 'push'])
    expect(push.exitCode, push.stderr).toBe(0)
    const result = await runCli(['measure', `/loopress-api/v1/${slug}`, '--count', '3', '--json'])
    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    return (JSON.parse(result.stdout) as MeasureJson).summary
  }

  const before = await measure(30)
  const after = await measure(1)

  expect(before.source).toBe('server')
  expect(before.queries!.median - after.queries!.median).toBe(29)
  expect(before.code.find((piece) => piece.label.includes(slug))?.queries).toBe(30)
})
