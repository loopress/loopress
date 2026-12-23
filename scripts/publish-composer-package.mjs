// Publishes a Composer package of this monorepo to its own GitHub repository, which Packagist
// reads: Packagist only knows one composer.json per repository, at its root. That repository is
// generated, one commit and one tag per version. The version comes from the package.json changesets
// maintains, the content from its "files". Does nothing when the version is already tagged.
//
// Usage: node scripts/publish-composer-package.mjs <package> <git remote>
//        node scripts/publish-composer-package.mjs <package> --build <empty or missing dir>
import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'

const [name, target, buildDir] = process.argv.slice(2)
if (!/^(coding-standard|php-attributes)$/.test(name ?? '') || !target || (target === '--build' && !buildDir)) {
  console.error('usage: publish-composer-package.mjs <coding-standard|php-attributes> <git remote | --build dir>')
  process.exit(2)
}

const run = (command, args, cwd) =>
  execFileSync(command, args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']}) // NOSONAR: release script, git and cp from PATH like every other build tool

const source = join(import.meta.dirname, '..', name)
const {files, version} = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))

function build(dir) {
  for (const file of files) {
    const from = join(source, file)
    // Written by `changeset version`: missing until the first release.
    if (file === 'CHANGELOG.md' && !existsSync(from)) continue
    // -L: the attribute classes and the license are links to the plugin's files. cpSync's
    // `dereference` leaves the links inside a folder as links.
    run('cp', ['-RL', from, join(dir, file)])
  }

  // Only of use inside the monorepo: the path to the sibling package, the test command.
  const manifest = JSON.parse(readFileSync(join(source, 'composer.json'), 'utf8'))
  delete manifest.repositories
  delete manifest.scripts
  // Both packages are released together, under the plugin's version: the preset takes its twin.
  if (manifest.require['loopress/php-attributes']) manifest.require['loopress/php-attributes'] = version
  writeFileSync(join(dir, 'composer.json'), JSON.stringify(manifest, null, 4) + '\n')
}

function publish(remote) {
  if (version === '0.0.0') {
    console.log(`${name}: no version released yet`)
    return
  }

  const tags = run('git', ['ls-remote', '--tags', remote, `refs/tags/${version}`])
  if (tags.trim() !== '') {
    console.log(`${name} ${version}: already published`)
    return
  }

  const dir = mkdtempSync(join(tmpdir(), `loopress-${name}-`))
  const git = (...args) => run('git', args, dir)
  try {
    git('init', '--quiet', '--initial-branch=main')
    git('remote', 'add', 'origin', remote)
    // Empty before the first release.
    if (git('ls-remote', '--heads', 'origin', 'refs/heads/main').trim() !== '') {
      git('fetch', '--quiet', '--depth=1', 'origin', 'main')
      git('reset', '--quiet', '--soft', 'FETCH_HEAD')
    }

    build(dir)
    git('add', '--all')
    git('config', 'user.name', 'github-actions[bot]')
    git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
    const commit = run('git', ['rev-parse', 'HEAD'], source).trim()
    git('commit', '--quiet', '--allow-empty', '-m', version, '-m', `Generated from loopress/loopress@${commit}`)
    git('tag', version)
    // Both or none: a pushed branch without its tag would be a release Packagist never sees.
    git('push', '--quiet', '--atomic', 'origin', 'HEAD:refs/heads/main', `refs/tags/${version}`)
    console.log(`${name} ${version}: published`)
  } finally {
    rmSync(dir, {force: true, recursive: true})
  }
}

if (target === '--build') {
  const dir = resolve(buildDir)
  mkdirSync(dir, {recursive: true})
  if (readdirSync(dir).length > 0) {
    console.error(`${dir} is not empty`)
    process.exit(2)
  }

  build(dir)
} else {
  publish(target)
}
