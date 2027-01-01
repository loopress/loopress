import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {uniqueSlug} from './helpers/rest.js'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], {cwd, encoding: 'utf8'})
}

// A takeover repo is committed: a pull with nothing new on the site must leave the files it
// tracks as they are, in their own key order and shape.
test('a pull with nothing new leaves tracked files as they are and creates no empty folder', async ({projectDir, runCli}) => {
  const slug = uniqueSlug('e2erewrite')
  // Not the order a pull writes (items, name, slug), and no final newline.
  mkdirSync(join(projectDir, 'menus'), {recursive: true})
  const menuFile = join(projectDir, 'menus', `${slug}.json`)
  writeFileSync(menuFile, '{\n  "slug": "' + slug + '",\n  "name": "E2E rewrite",\n  "items": []\n}')
  const push = await runCli(['menu', 'push', '--overwrite'])
  expect(push.exitCode, output(push)).toBe(0)

  const key = `group_${slug}`
  const groupFile = join(projectDir, 'acf', 'field-groups', `${key}.json`)
  mkdirSync(join(projectDir, 'acf', 'field-groups'), {recursive: true})
  // Only what its author wrote: ACF stores the defaults, a pull must not add them to the file.
  writeFileSync(groupFile, JSON.stringify({active: true, fields: [], key, location: [[{operator: '==', param: 'post_type', value: 'post'}]], title: 'E2E rewrite'}))
  const acfPush = await runCli(['acf', 'push', '--overwrite'])
  expect(acfPush.exitCode, output(acfPush)).toBe(0)

  git(projectDir, 'init', '-q')
  git(projectDir, 'add', '-A')
  git(projectDir, 'commit', '-q', '-m', 'takeover')

  const menu = readFileSync(menuFile, 'utf8')
  const group = readFileSync(groupFile, 'utf8')

  const pulled = await runCli(['menu', 'pull'])
  expect(pulled.exitCode, output(pulled)).toBe(0)
  const acf = await runCli(['acf', 'pull'])
  expect(acf.exitCode, output(acf)).toBe(0)
  const others = await runCli(['hook', 'pull'])
  expect(others.exitCode, output(others)).toBe(0)
  const routes = await runCli(['route', 'pull'])
  expect(routes.exitCode, output(routes)).toBe(0)

  expect(readFileSync(menuFile, 'utf8')).toBe(menu)
  expect(readFileSync(groupFile, 'utf8')).toBe(group)
  expect(git(projectDir, 'status', '--porcelain', '--', `menus/${slug}.json`, `acf/field-groups/${key}.json`)).toBe('')
  // The shared site may hold other specs' hooks and routes: only an empty folder is wrong.
  for (const folder of ['hooks', 'api']) {
    const path = join(projectDir, folder)
    if (existsSync(path)) expect(readdirSync(path).length, `${folder}/ is empty`).toBeGreaterThan(0)
  }
})

// Pulls wrote `warnings` into menu files before #244, and a hand-written custom item has no target:
// `lps diff` reads neither as a difference, so a pull must leave the file alone too.
test('a pull leaves a menu file with an old "warnings" key as it is', async ({projectDir, runCli}) => {
  const slug = uniqueSlug('e2ewarnings')
  mkdirSync(join(projectDir, 'menus'), {recursive: true})
  const file = join(projectDir, 'menus', `${slug}.json`)
  const item = {children: [], classes: [], description: '', object: 'custom', target: '', title: 'Shop', type: 'custom', url: '/shop/', xfn: ''}
  writeFileSync(file, JSON.stringify({slug, name: 'E2E warnings', items: [item], warnings: []}, null, 2))
  const before = readFileSync(file, 'utf8')
  const push = await runCli(['menu', 'push', '--overwrite'])
  expect(push.exitCode, output(push)).toBe(0)

  const pull = await runCli(['menu', 'pull', '--overwrite'])
  expect(pull.exitCode, output(pull)).toBe(0)
  expect(readFileSync(file, 'utf8')).toBe(before)
})
