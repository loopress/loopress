import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test} from './helpers/environment.js'

type SmokeJson = {checks: Array<{message?: string; ok: boolean; status?: number; target: string}>; ok: boolean}

test('passes on a site whose home page answers and whose hooks are fine', async ({runCli}) => {
  const result = await runCli(['smoke', '--json'])

  expect(result.exitCode, result.stderr).toBe(0)
  const report = JSON.parse(result.stdout) as SmokeJson
  expect(report.ok).toBe(true)
  expect(report.checks[0]?.status).toBe(200)
})

test('fails when a pushed hook throws while the site runs', async ({projectDir, runCli}) => {
  const hooksDir = join(projectDir, 'hooks')
  mkdirSync(hooksDir, {recursive: true})
  writeFileSync(
    join(hooksDir, 'smoke-thrower.php'),
    [
      '<?php',
      '',
      'declare(strict_types=1);',
      '',
      'use Loopress\\Hooks\\Attribute\\Action;',
      '',
      'final class SmokeThrower',
      '{',
      "    #[Action('template_redirect')]",
      '    public function run(): void',
      '    {',
      "        throw new \\RuntimeException('smoke boom');",
      '    }',
      '}',
      '',
    ].join('\n'),
  )

  const push = await runCli(['hook', 'push'])
  expect(push.exitCode, push.stderr).toBe(0)

  const result = await runCli(['smoke', '--json'])

  expect(result.exitCode).toBe(1)
  const report = JSON.parse(result.stdout) as SmokeJson
  expect(report.ok).toBe(false)
  expect(report.checks.at(-1)?.message).toContain('smoke boom')
})
