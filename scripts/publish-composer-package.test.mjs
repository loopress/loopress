// node --test scripts/publish-composer-package.test.mjs
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {appendFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {after, before, test} from 'node:test'

const root = join(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'loopress-publish-test-'))
const mono = join(tmp, 'mono')
const run = (cmd, args, cwd = mono) => execFileSync(cmd, args, {cwd, encoding: 'utf8'})
const git = (...args) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
const publish = (...args) => run('node', ['scripts/publish-composer-package.mjs', ...args])

function setVersion(name, version) {
  const file = join(mono, name, 'package.json')
  writeFileSync(file, JSON.stringify({...JSON.parse(readFileSync(file, 'utf8')), version}))
}

function commit() {
  git('add', '--all')
  git('commit', '--quiet', '-m', 'x')
}

before(() => {
  // A copy, so the versions can be set without touching the real package.json files.
  const tracked = run('git', ['ls-files', 'coding-standard', 'php-attributes', 'scripts', 'wordpress-plugin/LICENSE', 'wordpress-plugin/src/*/Attribute/*'], root)
  for (const file of tracked.split('\n').filter(Boolean)) {
    mkdirSync(dirname(join(mono, file)), {recursive: true})
    run('cp', ['-P', join(root, file), join(mono, file)], root)
  }

  mkdirSync(join(mono, '.changeset'))
  run('git', ['init', '--quiet', '--initial-branch=main'])
  commit()
})
after(() => rmSync(tmp, {force: true, recursive: true}))

test('a built package holds real files and no monorepo-only setting', () => {
  for (const name of ['php-attributes', 'coding-standard']) {
    const dir = join(tmp, `build-${name}`)
    publish(name, '--build', dir)
    for (const file of readdirSync(dir, {recursive: true})) {
      assert.equal(lstatSync(join(dir, file)).isSymbolicLink(), false, `${name}/${file} is a link`)
    }

    const manifest = JSON.parse(readFileSync(join(dir, 'composer.json'), 'utf8'))
    assert.equal(manifest.name, `loopress/${name}`)
    assert.equal(manifest.repositories, undefined)
  }

  assert.match(readFileSync(join(tmp, 'build-php-attributes/src/Hooks/Attribute/Action.php'), 'utf8'), /final readonly class Action/)
})

test('publishes each version once, on top of the previous one', () => {
  const remote = join(tmp, 'remote.git')
  run('git', ['init', '--quiet', '--bare', remote])
  const inRemote = (...args) => run('git', args, remote).trim()

  setVersion('php-attributes', '0.0.0')
  assert.match(publish('php-attributes', remote), /no version released yet/)
  assert.equal(inRemote('tag'), '')

  setVersion('php-attributes', '1.0.0')
  publish('php-attributes', remote)
  const first = inRemote('rev-parse', '1.0.0')

  appendFileSync(join(mono, 'php-attributes/README.md'), '\nmore\n')
  assert.match(publish('php-attributes', remote), /already published/)
  assert.equal(inRemote('rev-parse', 'main'), first)

  setVersion('php-attributes', '1.1.0')
  publish('php-attributes', remote)
  assert.equal(inRemote('tag'), '1.0.0\n1.1.0')
  assert.equal(inRemote('rev-parse', '1.1.0^'), first)
  assert.equal(inRemote('diff', '--name-only', '1.0.0', '1.1.0'), 'README.md')
})

test('refuses an unknown package', () => {
  assert.throws(() => publish('../cli', join(tmp, 'remote.git')), /usage/)
})

test('a changed attribute class needs a php-attributes changeset', () => {
  commit()
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  const check = () => run('node', ['scripts/check-attributes-changeset.mjs'])
  check()

  appendFileSync(join(mono, 'wordpress-plugin/src/Hooks/Attribute/Cron.php'), '// x\n')
  writeFileSync(join(mono, '.changeset/plugin.md'), '---\n"@loopress/wordpress-plugin": patch\n---\n\nx\n')
  commit()
  assert.throws(check, /Hooks\/Attribute\/Cron\.php/)

  writeFileSync(join(mono, '.changeset/attributes.md'), '---\n"@loopress/php-attributes": patch\n---\n\nx\n')
  commit()
  check()
})
