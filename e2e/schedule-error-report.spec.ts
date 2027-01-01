import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'

// A site connected before the hourly report existed has the twice-daily event only. The Console
// setting cannot put a site in that state without sending a real report, so a pushed route does it.
// No token is stored: nothing reaches the Loopress api.
function routeSource(className: string): string {
  return `<?php

declare(strict_types=1);

use Loopress\\Api\\Attribute\\Permission;

#[Permission(public: true)]
final class ${className}
{
    public function get(): array
    {
        return ['hourly' => wp_next_scheduled('loopress_error_report') !== false];
    }

    public function post(): array
    {
        wp_clear_scheduled_hook('loopress_error_report');
        wp_schedule_event(time() + 43200, 'twicedaily', 'loopress_site_report');

        return ['ok' => true];
    }

    public function delete(): array
    {
        wp_clear_scheduled_hook('loopress_error_report');
        wp_clear_scheduled_hook('loopress_site_report');
        delete_option('loopress_error_report_hour');

        return ['ok' => true];
    }
}
`
}

test('a connected site gets its hourly report on the first wp-admin visit after an update', async ({
  page,
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const stamp = `${Date.now()}${process.hrtime.bigint() % 1000n}`
  const name = `e2e-hourly-${stamp}`
  const url = `${wp.url}/wp-json/loopress-api/v1/${name}`
  mkdirSync(join(projectDir, 'routes'), {recursive: true})
  writeFileSync(join(projectDir, 'routes', `${name}.php`), routeSource(`E2eHourly${stamp}`))
  const push = await runCli(['route', 'push', '--no-prune'])
  expect(push.exitCode, output(push)).toBe(0)

  try {
    // Logging the `page` fixture in visited wp-admin already: this is after it.
    expect((await request.post(url)).status()).toBe(200)
    expect(await (await request.get(url)).json()).toEqual({hourly: false})

    await page.goto(`${wp.url}/wp-admin/`)
    expect(await (await request.get(url)).json()).toEqual({hourly: true})
  } finally {
    await request.delete(url)
    await runCli(['route', 'rm', name, '--yes'])
  }
})
