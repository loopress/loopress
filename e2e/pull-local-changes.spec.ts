import {execFileSync} from 'node:child_process'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {uniqueSlug} from './helpers/rest.js'

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], {cwd, stdio: 'ignore'})
}

const declared: string[] = []
test.afterEach(async ({runCli}) => {
  for (const slug of declared.splice(0)) await runCli(['role', 'rm', slug, '--yes'])
})

// A pull rewrites files, so over uncommitted work it stops and names the files: Git cannot bring
// that work back (Principles, rule 6). `--overwrite` is the way to force it.
test('a pull refuses to overwrite uncommitted local changes', async ({projectDir, runCli}) => {
  const slug = uniqueSlug('e2epull')
  declared.push(slug)
  mkdirSync(join(projectDir, 'roles'), {recursive: true})
  writeFileSync(join(projectDir, 'roles', `${slug}.json`), JSON.stringify({capabilities: {read: true}, name: 'E2E pull'}, null, 2) + '\n')
  const push = await runCli(['role', 'push', '--overwrite'])
  expect(push.exitCode, output(push)).toBe(0)

  const first = await runCli(['role', 'pull'])
  expect(first.exitCode, output(first)).toBe(0)

  const file = `${slug}.json`
  const path = join(projectDir, 'roles', file)
  const pulled = readFileSync(path, 'utf8')

  git(projectDir, 'init', '-q')
  git(projectDir, 'add', '.')
  git(projectDir, 'commit', '-q', '-m', 'pulled')

  const clean = await runCli(['role', 'pull'])
  expect(clean.exitCode, output(clean)).toBe(0)

  writeFileSync(path, '{"edited": true}\n')

  const dry = await runCli(['role', 'pull', '--dry-run'])
  expect(dry.exitCode, output(dry)).toBe(0)
  expect(output(dry)).toContain(`roles/${file}`)
  expect(readFileSync(path, 'utf8')).toBe('{"edited": true}\n')

  const refused = await runCli(['role', 'pull'])
  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).toContain(`roles/${file}`)
  expect(readFileSync(path, 'utf8')).toBe('{"edited": true}\n')

  const forced = await runCli(['role', 'pull', '--overwrite'])
  expect(forced.exitCode, output(forced)).toBe(0)
  expect(readFileSync(path, 'utf8')).toBe(pulled)
})
