import type {APIRequestContext} from '@playwright/test'

import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test, type WpCredentials} from './helpers/environment.js'
import {restDelete, restGet, restPut, uniqueSlug} from './helpers/rest.js'

// What a push leaves on the site when it does not go to the end: an item somebody edits while it
// runs, a step the site refuses. Read from the site, never from what the push printed.

function writeFile(projectDir: string, dir: string, file: string, content: string): void {
  mkdirSync(join(projectDir, dir), {recursive: true})
  writeFileSync(join(projectDir, dir, file), content)
}

function writeOption(projectDir: string, name: string, value: string): void {
  writeFile(projectDir, 'options', `${name}.json`, JSON.stringify({autoload: 'off', name, value}))
}

async function optionValue(request: APIRequestContext, wp: WpCredentials, name: string): Promise<unknown> {
  const response = await restGet(request, wp, `loopress/v1/options/${name}`)
  if (response.status() === 404) return undefined
  expect(response.ok(), `${name}: ${response.status()}`).toBe(true)
  return ((await response.json()) as {value: unknown}).value
}

let options: string[] = []
let hooks: string[] = []

test.afterEach(async ({request, wp}) => {
  for (const name of hooks) await restDelete(request, wp, `loopress/v1/hook-files?filename=${name}`)
  for (const name of options) await restDelete(request, wp, `loopress/v1/options/${name}`)
  hooks = []
  options = []
})

test('an option edited on the site while the push runs is not overwritten, the others are pushed', async ({projectDir, request, runCli, wp}) => {
  const stamp = uniqueSlug('')
  const first = `e2e_opt_race_a_${stamp}`
  const second = `e2e_opt_race_b_${stamp}`
  options = [first, second]
  for (const name of options) writeOption(projectDir, name, 'v1')
  expect((await runCli(['option', 'push', '--overwrite'])).exitCode).toBe(0)

  // Somebody saves the second option at the very moment the push writes the first one: a filter on
  // that request makes the edit, so the test depends on no delay.
  const hook = `e2e-race-${stamp}`
  hooks = [hook]
  const added = await restPut(request, wp, 'loopress/v1/hook-files', {
    content: [
      '<?php',
      '',
      'declare(strict_types=1);',
      '',
      'use Loopress\\Hooks\\Attribute\\Filter;',
      '',
      `final class E2eRace${stamp}`,
      '{',
      "    #[Filter('rest_pre_dispatch', acceptedArgs: 3)]",
      '    public function edit(mixed $result, \\WP_REST_Server $server, \\WP_REST_Request $request): mixed',
      '    {',
      `        if ($request->get_method() === 'PUT' && $request->get_route() === '/loopress/v1/options/${first}') {`,
      `            update_option('${second}', 'edited in wp-admin');`,
      '        }',
      '',
      '        return $result;',
      '    }',
      '}',
      '',
    ].join('\n'),
    filename: hook,
  })
  expect(added.ok(), await added.text()).toBe(true)

  for (const name of options) writeOption(projectDir, name, 'v2')
  const push = await runCli(['option', 'push'])

  expect(await optionValue(request, wp, first)).toBe('v2')
  expect(await optionValue(request, wp, second)).toBe('edited in wp-admin')
  expect(push.exitCode, output(push)).not.toBe(0)
  expect(output(push)).toContain(`"${second}" changed on`)
})

test('--json says why an item failed and what was left out, for a push alone and as a step of lps push', async ({projectDir, runCli}) => {
  const slug = `e2e${uniqueSlug('')}`.slice(0, 20)
  writeFile(projectDir, 'cpt', `${slug}.json`, JSON.stringify({public: true, register_meta_box_cb: 'phpinfo'}))
  writeFile(projectDir, 'cpt', 'broken.json', '{oops')

  const alone = await runCli(['cpt', 'push', '--json'])
  expect(alone.exitCode, output(alone)).not.toBe(0)
  const {warnings} = JSON.parse(alone.stdout) as {warnings: string[]}
  expect(warnings).toContainEqual(expect.stringMatching(new RegExp(`^Failed to push ${slug}: .*register_meta_box_cb`)))
  expect(warnings).toContainEqual(expect.stringContaining('broken.json'))

  const all = await runCli(['push', '--only', 'cpt', '--json'])
  expect(all.exitCode, output(all)).not.toBe(0)
  expect((JSON.parse(all.stdout) as {warnings: string[]}).warnings).toContainEqual(
    expect.stringMatching(new RegExp(`^post types: Failed to push ${slug}: .*register_meta_box_cb`)),
  )
})

test('lps push stops at the first step the site refuses: later steps write nothing, and it says so', async ({projectDir, request, runCli, wp}) => {
  const stamp = uniqueSlug('')
  const option = `e2e_opt_stop_${stamp}`
  options = [option]
  // The post type goes before the options, and the site refuses an argument that runs PHP code.
  writeFile(projectDir, 'cpt', `e2e${stamp}.json`, JSON.stringify({public: true, register_meta_box_cb: 'phpinfo'}))
  writeOption(projectDir, option, 'never pushed')

  const push = await runCli(['push', '--overwrite', '--yes'])

  expect(push.exitCode, output(push)).not.toBe(0)
  expect(output(push)).toContain('Not attempted:')
  expect(output(push)).not.toContain('All resources pushed')
  expect(await optionValue(request, wp, option)).toBeUndefined()
})
