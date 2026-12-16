import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'

// A pushed or rolled back PHP file must answer on the very next request, not once OPcache
// revalidates it (`opcache.revalidate_freq`, 2 seconds on the official image, and never with
// `opcache.validate_timestamps=0`). The site would otherwise keep running a removed or rolled
// back hook. Same path, new code, no polling.
//
// A hook pushed first pins `opcache.revalidate_freq` to an hour for every request, so a file the
// plugin forgot to invalidate stays stale for the whole test instead of for two seconds.
const PIN = `<?php

declare(strict_types=1);

use Loopress\\Hooks\\Attribute\\Action;

final class E2eOpcachePin
{
    #[Action('init', priority: 0)]
    public function pin(): void
    {
        ini_set('opcache.revalidate_freq', '3600');
    }
}
`

function routeSource(className: string, version: string): string {
  return [
    '<?php',
    '',
    'declare(strict_types=1);',
    '',
    'use Loopress\\Api\\Attribute\\Permission;',
    '',
    '#[Permission(public: true)]',
    `final class ${className}`,
    '{',
    '    public function get(): array',
    '    {',
    `        return ['version' => '${version}', 'pin' => ini_get('opcache.revalidate_freq')];`,
    '    }',
    '}',
    '',
  ].join('\n')
}

test('a route pushed again, or rolled back, answers the new code on the very next request', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const stamp = `${Date.now()}${process.hrtime.bigint() % 1000n}`
  const routeName = `e2e-opcache-${stamp}`
  const className = `E2eOpcache${stamp}`
  const hooksDir = join(projectDir, 'hooks')
  const routesDir = join(projectDir, 'routes')
  const routeFile = join(routesDir, `${routeName}.php`)
  mkdirSync(hooksDir, {recursive: true})
  mkdirSync(routesDir, {recursive: true})

  const version = async (): Promise<string> => {
    const response = await request.get(`${wp.url}/wp-json/loopress-api/v1/${routeName}`)
    expect(response.status()).toBe(200)
    const body = (await response.json()) as {pin: string; version: string}
    // The pin ran before the route did, or a stale file would go unnoticed.
    expect(body.pin).toBe('3600')
    return body.version
  }

  writeFileSync(join(hooksDir, 'e2e-opcache-pin.php'), PIN)
  const pinPush = await runCli(['hook', 'push', '--overwrite'])
  expect(pinPush.exitCode, output(pinPush)).toBe(0)

  try {
    writeFileSync(routeFile, routeSource(className, 'one'))
    const first = await runCli(['route', 'push', '--overwrite'])
    expect(first.exitCode, output(first)).toBe(0)
    expect(await version()).toBe('one')

    writeFileSync(routeFile, routeSource(className, 'two'))
    const second = await runCli(['route', 'push'])
    expect(second.exitCode, output(second)).toBe(0)
    expect(await version()).toBe('two')

    const rollback = await runCli(['route', 'rollback', '--yes'])
    expect(rollback.exitCode, output(rollback)).toBe(0)
    expect(await version()).toBe('one')
  } finally {
    await runCli(['route', 'rm', routeName, '--yes'])
    await runCli(['hook', 'rm', 'e2e-opcache-pin', '--yes'])
  }
})
