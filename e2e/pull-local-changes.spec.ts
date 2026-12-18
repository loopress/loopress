import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {restDelete, restPut, uniqueSlug} from './helpers/rest.js'

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], {cwd, stdio: 'ignore'})
}

const declared: string[] = []
const options: string[] = []

test.afterEach(async ({request, runCli, wp}) => {
  for (const slug of declared.splice(0)) await runCli(['role', 'rm', slug, '--yes'])
  for (const name of options.splice(0)) await restDelete(request, wp, `loopress/v1/options/${name}`)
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

// The guard stops a pull only for the files it would change: the uncommitted loopress.json `lps
// init` leaves is no reason to refuse the `lps pull` it advises next.
test('a pull goes on over uncommitted files it leaves as they are', async ({projectDir, runCli}) => {
  git(projectDir, 'init', '-q')
  const config = readFileSync(join(projectDir, 'loopress.json'), 'utf8')

  const pull = await runCli(['pull', '--yes', '--skip-unsupported'])
  expect(pull.exitCode, output(pull)).toBe(0)
  expect(readFileSync(join(projectDir, 'loopress.json'), 'utf8')).toBe(config)
})

// The getting started loop: add, push, pull a wp-admin change, push again, with no --overwrite.
// Neither a newly tracked option nor a pulled one is an outside change, and a push leaves the
// file as the next pull writes it.
test('an option goes through add, push, pull and push again with no refusal', async ({projectDir, request, runCli, wp}) => {
  const name = `e2e_guard_${Date.now()}`
  options.push(name)
  expect((await restPut(request, wp, `loopress/v1/options/${name}`, {autoload: 'yes', value: 'first'})).ok()).toBe(true)
  const file = join(projectDir, 'options', `${name}.json`)
  git(projectDir, 'init', '-q')

  const add = await runCli(['option', 'add', name])
  expect(add.exitCode, output(add)).toBe(0)
  git(projectDir, 'add', '.')
  git(projectDir, 'commit', '-q', '-m', 'track')

  writeFileSync(file, readFileSync(file, 'utf8').replace('"first"', '"from git"'))
  const push = await runCli(['option', 'push'])
  expect(push.exitCode, output(push)).toBe(0)
  git(projectDir, 'commit', '-q', '-am', 'edit')

  const pushed = readFileSync(file, 'utf8')
  for (const round of [1, 2]) {
    const pull = await runCli(['option', 'pull', '--yes'])
    expect(pull.exitCode, `pull ${round}: ${output(pull)}`).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(pushed)
  }

  expect((await restPut(request, wp, `loopress/v1/options/${name}`, {value: 'from wp-admin'})).ok()).toBe(true)
  const pull = await runCli(['option', 'pull', '--yes'])
  expect(pull.exitCode, output(pull)).toBe(0)
  expect(readFileSync(file, 'utf8')).toContain('"from wp-admin"')
  git(projectDir, 'commit', '-q', '-am', 'pulled')

  writeFileSync(file, readFileSync(file, 'utf8').replace('"from wp-admin"', '"from git again"'))
  const again = await runCli(['option', 'push'])
  expect(again.exitCode, output(again)).toBe(0)
})

// An orphan holding uncommitted work is kept, the rest of the pull goes on: nothing is lost.
test('a pull keeps an uncommitted file the site no longer has, --overwrite removes it', async ({projectDir, request, runCli, wp}) => {
  const name = `e2e_kept_${Date.now()}`
  options.push(name)
  expect((await restPut(request, wp, `loopress/v1/options/${name}`, {autoload: 'yes', value: 'first'})).ok()).toBe(true)
  const file = join(projectDir, 'options', `${name}.json`)
  git(projectDir, 'init', '-q')
  const add = await runCli(['option', 'add', name])
  expect(add.exitCode, output(add)).toBe(0)
  git(projectDir, 'add', '.')
  git(projectDir, 'commit', '-q', '-m', 'track')

  writeFileSync(file, readFileSync(file, 'utf8').replace('"first"', '"mine"'))
  expect((await restDelete(request, wp, `loopress/v1/options/${name}`)).ok()).toBe(true)

  const kept = await runCli(['option', 'pull', '--yes'])
  expect(kept.exitCode, output(kept)).toBe(0)
  expect(output(kept)).toContain(`Kept ${name}.json: uncommitted local changes, run with --overwrite to remove it.`)
  expect(readFileSync(file, 'utf8')).toContain('"mine"')

  const forced = await runCli(['option', 'pull', '--yes', '--overwrite'])
  expect(forced.exitCode, output(forced)).toBe(0)
  expect(existsSync(file)).toBe(false)
})

// A refused pull must not have said it wrote anything: the files are put back, so no line
// claims "Wrote" or "Added" (plugin pull) before the refusal.
test('a refused pull prints no line saying it wrote something', async ({projectDir, runCli}) => {
  git(projectDir, 'init', '-q')
  git(projectDir, 'add', '.')
  git(projectDir, 'commit', '-q', '-m', 'init')
  const config = readFileSync(join(projectDir, 'loopress.json'), 'utf8')
  writeFileSync(join(projectDir, 'loopress.json'), config.replace(/\n?$/, '\n\n'))

  const refused = await runCli(['plugin', 'pull', '--plugin', 'hello-dolly'])
  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).not.toContain('Wrote')
  expect(output(refused)).not.toContain('Added')
})

// `lps pull` plans every resource before the first one writes: an uncommitted file of a late one
// (options) stops the run before an earlier one (roles) rewrites anything.
test('lps pull refused by one resource writes nothing for any other', async ({projectDir, request, runCli, wp}) => {
  const slug = uniqueSlug('e2eall')
  declared.push(slug)
  const role = join(projectDir, 'roles', `${slug}.json`)
  mkdirSync(join(projectDir, 'roles'), {recursive: true})
  writeFileSync(role, JSON.stringify({capabilities: {read: true}, name: 'E2E all'}, null, 2) + '\n')
  expect((await runCli(['role', 'push', '--overwrite'])).exitCode).toBe(0)
  const name = `e2e_all_${Date.now()}`
  options.push(name)
  expect((await restPut(request, wp, `loopress/v1/options/${name}`, {autoload: 'yes', value: 'first'})).ok()).toBe(true)
  expect((await runCli(['option', 'add', name])).exitCode).toBe(0)
  expect((await runCli(['role', 'pull'])).exitCode).toBe(0)
  git(projectDir, 'init', '-q')
  git(projectDir, 'add', '.')
  git(projectDir, 'commit', '-q', '-m', 'pulled')
  const committedRole = readFileSync(role, 'utf8')

  // The site moves on for both: the role through a push of a version put back afterwards.
  writeFileSync(role, JSON.stringify({capabilities: {edit_posts: true, read: true}, name: 'E2E all'}, null, 2) + '\n')
  expect((await runCli(['role', 'push', '--overwrite'])).exitCode).toBe(0)
  git(projectDir, 'checkout', '--', '.')
  expect((await restPut(request, wp, `loopress/v1/options/${name}`, {autoload: 'yes', value: 'site'})).ok()).toBe(true)
  const option = join(projectDir, 'options', `${name}.json`)
  writeFileSync(option, readFileSync(option, 'utf8').replace('"first"', '"mine"'))

  const refused = await runCli(['pull', '--yes'])
  expect(refused.exitCode, output(refused)).not.toBe(0)
  expect(output(refused)).toContain(`options: Refusing to pull over 1 file with uncommitted changes: options/${name}.json`)
  expect(readFileSync(role, 'utf8')).toBe(committedRole)
  expect(readFileSync(option, 'utf8')).toContain('"mine"')
})
