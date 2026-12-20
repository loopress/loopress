#!/usr/bin/env node
// Assembles one edition of the plugin into a staging directory and zips it. Both editions
// are built from the same source tree; see README.md for the split. Flavor argument to
// product name: 'light' -> Loopress Light (loopress-light.zip), 'full' -> Loopress Full
// (loopress-full.zip).
//
// Usage: node scripts/build-flavor.cjs <light|full>
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const crypto = require('node:crypto')

const root = path.resolve(__dirname, '..')

// Single source of truth for which src/ features are Full-only: parsed out of the
// LOOPRESS_FULL_START/END block in loopress.php (the `foreach (['Dependencies', ...])`
// array) instead of being duplicated here by hand, so the two can never
// drift out of sync. loopress.php has more than one LOOPRESS_FULL_START/END block (the
// activation hook has its own), so this matches every block and picks the one with the
// feature-bootstrap foreach rather than assuming it's the first.
function deriveFullOnlyFeatures(root) {
  const entry = fs.readFileSync(path.join(root, 'loopress.php'), 'utf8')
  const fullBlocks = entry.matchAll(/LOOPRESS_FULL_START \*\/([\s\S]*?)\/\* LOOPRESS_FULL_END/g)
  for (const fullBlock of fullBlocks) {
    const foreachArray = fullBlock[1].match(/foreach\s*\(\[([^\]]*)\]\s*as/)
    if (foreachArray) {
      return [...foreachArray[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
    }
  }
  throw new Error('Could not find the Full feature list in loopress.php')
}

// Every path used below is built from `root` plus a literal string segment taken from
// this object, never from the CLI argument itself: the argument only ever selects which
// one of these two fixed configs to use (via the regex-validated lookup below), so there
// is no way for a "faulty" argument to make the script read or write outside these paths.
const FLAVORS = {
  light: {
    zipName: 'loopress-light',
    productName: 'Loopress Light',
    textDomain: 'loopress-light',
    readmeSource: 'flavors/light/readme.txt',
    frontendEntry: 'frontend/light/index.tsx',
    stripFullBlock: true,
    // Full-only src/ subdirectories, absent from this edition's zip, not merely inactive.
    fullOnlySrcDirs: deriveFullOnlyFeatures(root),
    includeUninstall: false,
    // composer/composer backs the Dependencies feature, sentry/sentry backs the Sentry
    // feature, both excluded above via fullOnlySrcDirs. Everything else composer.json
    // requires (php-di, nyholm/psr7, psr/http-client) is a runtime dependency of shared
    // code (ContainerFactory, WpHttpClient) and must ship in light's vendor/ too.
    fullOnlyComposerPackages: ['composer/composer', 'sentry/sentry'],
  },
  full: {
    zipName: 'loopress-full',
    productName: 'Loopress Full',
    textDomain: 'loopress-full',
    readmeSource: 'readme.txt',
    frontendEntry: 'frontend/full/index.tsx',
    stripFullBlock: false,
    fullOnlySrcDirs: [],
    includeUninstall: true,
    fullOnlyComposerPackages: [],
  },
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The source says it runs from the repo, every packaged zip must say it doesn't: a missing
// line throws instead of shipping a release that stops its usage ping and shows "dev", or one
// that wp-admin lists as "Loopress Dev".
const SOURCE_CHECKOUT_LINE = "define('LOOPRESS_SOURCE_CHECKOUT', true);"
const SOURCE_NAME_LINE = 'Plugin Name: Loopress Dev'
function stampRelease(entry, productName) {
  for (const line of [SOURCE_CHECKOUT_LINE, SOURCE_NAME_LINE]) {
    if (!entry.includes(line)) {
      throw new Error(`Could not find ${line} in loopress.php`)
    }
  }
  return entry
    .replace(SOURCE_CHECKOUT_LINE, "define('LOOPRESS_SOURCE_CHECKOUT', false);")
    .replace(SOURCE_NAME_LINE, `Plugin Name: ${productName}`)
}

// PHP-Scoper prefixes the bundled vendor/ (step 5a). A build-time tool only, nothing of it ships:
// a pinned release phar rather than a require-dev package (no lockfile churn, no dependency
// conflict with Psalm or Rector), downloaded once, checked against its sha256, cached.
const PHP_SCOPER = {
  version: '0.18.20',
  sha256: '5e35e4a89ea53b2c70a19bfa8a856e4f9080aa12eb13a5bce650bb69d08eb122',
}

// A new 32-hex key for one of our `files` autoload entries (step 5a): only its uniqueness matters.
function rekeyFileIdentifier(id) {
  return crypto.createHash('sha256').update(`LoopressVendor:${id}`).digest('hex').slice(0, 32)
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function phpScoperPhar() {
  const cacheDir = path.join(root, '.build-cache')
  const phar = path.join(cacheDir, `php-scoper-${PHP_SCOPER.version}.phar`)
  if (fs.existsSync(phar) && sha256(phar) === PHP_SCOPER.sha256) return phar

  fs.mkdirSync(cacheDir, { recursive: true })
  const download = `${phar}.download`
  const url = `https://github.com/humbug/php-scoper/releases/download/${PHP_SCOPER.version}/php-scoper.phar`
  run('curl', ['-fsSL', '--retry', '3', '-o', download, url], root)
  const actual = sha256(download)
  if (actual !== PHP_SCOPER.sha256) {
    fs.rmSync(download, { force: true })
    throw new Error(`php-scoper.phar ${PHP_SCOPER.version}: sha256 ${actual}, expected ${PHP_SCOPER.sha256}`)
  }
  fs.renameSync(download, phar)
  return phar
}

// The WordPress symbols PHP-Scoper must leave global come from php-stubs/wordpress-stubs, a dev
// dependency. CI packs without the dev vendor/, so install the locked version into the cache then.
function wordpressStubs() {
  const fromDevVendor = path.join(root, 'vendor', 'php-stubs', 'wordpress-stubs', 'wordpress-stubs.php')
  if (fs.existsSync(fromDevVendor)) return fromDevVendor

  const lock = JSON.parse(fs.readFileSync(path.join(root, 'composer.lock'), 'utf8'))
  const locked = (lock['packages-dev'] || []).find((p) => p.name === 'php-stubs/wordpress-stubs')
  if (!locked) throw new Error('php-stubs/wordpress-stubs is not in composer.lock')
  const dir = path.join(root, '.build-cache', `wordpress-stubs-${locked.version}`)
  const stubs = path.join(dir, 'vendor', 'php-stubs', 'wordpress-stubs', 'wordpress-stubs.php')
  if (!fs.existsSync(stubs)) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'composer.json'), JSON.stringify({ require: { 'php-stubs/wordpress-stubs': locked.version } }))
    run('composer', ['install', '--no-interaction', '--no-plugins', '--no-scripts', '--prefer-dist'], dir)
  }
  return stubs
}

// The source passes 'loopress' as the text domain of every translation call, PHP and JS alike,
// a placeholder for whichever edition is built: each zip must use its own slug as its domain, or
// WordPress never loads its language pack and Plugin Check flags a mismatch. Only a 'loopress'
// literal closing a call's argument list is a domain: the same word as a menu slug, an array key
// or a compared value never sits there. Works on minified output too, `,"loopress")`.
const TEXT_DOMAIN_ARGUMENT = /(,\s*)(['"])loopress\2(,?\s*\))/g
function rewriteTextDomain(source, textDomain) {
  return source.replace(TEXT_DOMAIN_ARGUMENT, (_, before, quote, after) => `${before}${quote}${textDomain}${quote}${after}`)
}

function rewriteTextDomainInDir(dir, textDomain) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      rewriteTextDomainInDir(entryPath, textDomain)
    } else if (entry.name.endsWith('.php')) {
      const source = fs.readFileSync(entryPath, 'utf8')
      const rewritten = rewriteTextDomain(source, textDomain)
      if (rewritten !== source) fs.writeFileSync(entryPath, rewritten)
    }
  }
}

function run(cmd, args, cwd, options = {}) {
  return execFileSync(cmd, args, { cwd, stdio: 'inherit', ...options })
}

// Guarded so the file can be `require()`d (e.g. from tests, to reuse deriveFullOnlyFeatures)
// without triggering a full build as a side effect.
if (require.main === module) {
  // Validated against a literal allowlist pattern (not just an object-key lookup) so that
  // static analysis can see, right here, that flavorArg can only ever be "light" or "full"
  // before it is used to build any path below.
  const flavorArg = process.argv[2]
  if (typeof flavorArg !== 'string' || !/^(?:light|full)$/.test(flavorArg)) {
    console.error('Usage: node scripts/build-flavor.cjs <light|full>')
    process.exit(1)
  }
  const flavor = FLAVORS[flavorArg]

  // Resolve and bound-check stageDir against its parent directory, rather than trusting the
  // join above: this is the pattern static analysis actually recognizes as clearing the
  // taint on `flavorArg`, since a regex check on the source value alone isn't enough once
  // it flows into a joined path (see the many `fs.*` calls below that read/write under
  // stageDir).
  const buildStageRoot = path.resolve(root, '.build-stage')
  const stageDir = path.resolve(buildStageRoot, flavorArg)
  if (stageDir !== buildStageRoot && !stageDir.startsWith(buildStageRoot + path.sep)) {
    console.error('Refusing to build outside the .build-stage directory')
    process.exit(1)
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

  fs.rmSync(stageDir, { recursive: true, force: true })
  fs.mkdirSync(stageDir, { recursive: true })

  // 1. PHP source: src/Dependencies/ (Composer management), src/Update/ (update check), and
  // src/Snippets/ (Code Snippets / WPCode sync) only ship in the full edition. Even in the
  // light build, these directories must be absent from the artifact, not merely inactive:
  // wordpress.org guidelines forbid the Composer feature outright, reserve update-checking
  // for their own SVN-based flow, and rejected the snippet sync REST endpoints themselves as
  // a remote arbitrary-code-deployment mechanism, so Loopress Light must never carry any of
  // the three, even dormant code.
  const excludedSrcDirs = flavor.fullOnlySrcDirs.map((dir) => path.join(root, 'src', dir))
  fs.cpSync(path.join(root, 'src'), path.join(stageDir, 'src'), {
    recursive: true,
    filter: (src) => !excludedSrcDirs.some((dir) => src === dir || src.startsWith(dir + path.sep)),
  })
  rewriteTextDomainInDir(path.join(stageDir, 'src'), flavor.textDomain)

  // 2. Entry file: strip or keep the marked Full block, patch the header for the full edition.
  const START = '/* LOOPRESS_FULL_START */'
  const END = '/* LOOPRESS_FULL_END */'
  let entry = fs.readFileSync(path.join(root, 'loopress.php'), 'utf8')
  const blockPattern = new RegExp(`[ \\t]*${escapeRegExp(START)}[\\s\\S]*?${escapeRegExp(END)}\\n?`, 'g')

  if (flavor.stripFullBlock) {
    entry = entry.replace(blockPattern, '')
  } else {
    // Keep the code between the markers, drop only the marker comment lines themselves.
    entry = entry.replace(new RegExp(`[ \\t]*${escapeRegExp(START)}\\n`, 'g'), '')
    entry = entry.replace(new RegExp(`[ \\t]*${escapeRegExp(END)}\\n`, 'g'), '')
    // Full's own description, the source header describes Light.
    entry = entry.replace(
      /^ \* Description:.*$/m,
      ' * Update URI: https://loopress.dev\n * Description: Everything in Loopress Light, plus hooks, REST routes, dynamic blocks, single-page apps, coded pages, block templates and patterns, snippets and Composer packages, deployed from Git with the Loopress CLI.',
    )
  }

  // Same text domain placeholder as src/ (rewriteTextDomain), plus the header naming it.
  entry = entry.replace('Text Domain: loopress', `Text Domain: ${flavor.textDomain}`)
  entry = rewriteTextDomain(entry, flavor.textDomain)

  fs.writeFileSync(path.join(stageDir, 'loopress.php'), stampRelease(entry, flavor.productName))

  // 3. uninstall.php: full-edition only, it cleans up wp-content/loopress/ which only
  // that edition ever creates.
  if (flavor.includeUninstall) {
    fs.copyFileSync(path.join(root, 'uninstall.php'), path.join(stageDir, 'uninstall.php'))
  }

  // 4. readme.txt: each edition has its own. The root readme.txt describes the full
  // edition, since development always targets that feature set by default;
  // flavors/light/readme.txt holds the wordpress.org-only cut-down variant.
  fs.copyFileSync(path.join(root, flavor.readmeSource), path.join(stageDir, 'readme.txt'))

  // 5. composer.json + vendor/: full ships every require staged and installed fresh; light
  // drops the Full-only packages (fullOnlyComposerPackages) and keeps the rest.
  const rootComposerJson = JSON.parse(fs.readFileSync(path.join(root, 'composer.json'), 'utf8'))
  const stageComposerJson = { ...rootComposerJson }
  if (flavor.fullOnlyComposerPackages.length > 0) {
    stageComposerJson.require = Object.fromEntries(
      Object.entries(rootComposerJson.require).filter(
        ([pkgName]) => !flavor.fullOnlyComposerPackages.includes(pkgName),
      ),
    )
  }
  delete stageComposerJson['require-dev']
  delete stageComposerJson.scripts
  fs.writeFileSync(path.join(stageDir, 'composer.json'), JSON.stringify(stageComposerJson, null, 4))

  // The full flavor ships the same composer.json as the repo root, so the root lock file
  // is still valid for it: reusing it makes `composer install` reproducible (exact versions
  // already tested by CI) instead of re-resolving from scratch on every build. Light's
  // require is a strict subset (see fullOnlyComposerPackages above), which the root lock
  // doesn't match, so it always resolves fresh instead.
  const rootComposerLock = path.join(root, 'composer.lock')
  if (flavor.fullOnlyComposerPackages.length === 0 && fs.existsSync(rootComposerLock)) {
    fs.copyFileSync(rootComposerLock, path.join(stageDir, 'composer.lock'))
  }
  run('composer', ['install', '--no-dev', '--no-interaction', '--prefer-dist', '--optimize-autoloader'], stageDir)

  // 5a. Prefix every bundled library, Composer included, under LoopressVendor\ (scoper.inc.php):
  // the autoload stack is shared by every plugin of a request, so an unprefixed copy lets another
  // plugin's version of a library load in place of ours, or ours in place of theirs.
  const wpExcludes = path.join(stageDir, '.wordpress-excludes.json')
  fs.writeFileSync(wpExcludes, run('php', [path.join(root, 'scripts', 'wordpress-excludes.php'), wordpressStubs()], root, { stdio: ['ignore', 'pipe', 'inherit'] }))
  run(
    'php',
    ['-d', 'memory_limit=2G', phpScoperPhar(), 'add-prefix', `--config=${path.join(root, 'scoper.inc.php')}`, '--force', '--no-interaction', '--quiet'],
    stageDir,
    { env: { ...process.env, LOOPRESS_SCOPE_DIR: stageDir, LOOPRESS_WP_EXCLUDES: wpExcludes } },
  )
  const scopedDir = path.join(stageDir, '.scoped')
  // Our own code is not run through PHP-Scoper (it reprints files and loses the phpcs annotations
  // Plugin Check reads): prefix-src.php rewrites only its references to the bundled libraries.
  run('php', [path.join(root, 'scripts', 'prefix-src.php'), 'LoopressVendor', path.join(stageDir, 'vendor', 'composer', 'installed.json'), path.join(stageDir, 'src'), path.join(stageDir, 'loopress.php'), path.join(stageDir, 'uninstall.php')], stageDir)
  for (const entry of ['vendor', 'composer.json']) {
    if (!fs.existsSync(path.join(scopedDir, entry))) continue
    fs.rmSync(path.join(stageDir, entry), { recursive: true, force: true })
    fs.renameSync(path.join(scopedDir, entry), path.join(stageDir, entry))
  }
  fs.rmSync(scopedDir, { recursive: true, force: true })
  // PHP-Scoper's own autoloader, for exposed symbols: we expose none, and Composer's regenerated
  // vendor/autoload.php never loads it. Its global function stubs would only be dead weight.
  fs.rmSync(path.join(stageDir, 'vendor', 'scoper-autoload.php'), { force: true })
  fs.rmSync(wpExcludes, { force: true })
  // The scoped installed.json carries the prefixed namespaces: regenerate the autoloader from it.
  run('composer', ['dump-autoload', '--no-dev', '--no-interaction', '--classmap-authoritative'], stageDir)
  // Composer includes each `files` entry once per request, keyed by md5(package:path) in
  // $GLOBALS['__composer_autoload_files']. Scoping keeps package and path, so another plugin's
  // unprefixed copy of the same package (react/promise, php-di, sentry...) would make PHP skip our
  // prefixed functions, or ours theirs. Re-key ours so the two copies are both included.
  for (const file of ['autoload_static.php', 'autoload_files.php']) {
    const filePath = path.join(stageDir, 'vendor', 'composer', file)
    if (!fs.existsSync(filePath)) continue
    const source = fs.readFileSync(filePath, 'utf8')
    fs.writeFileSync(
      filePath,
      source.replace(/'([0-9a-f]{32})' =>/g, (_, id) => `'${rekeyFileIdentifier(id)}' =>`),
    )
  }
  // Fails the build if anything of ours is still in the global space another plugin shares:
  // a new dependency, a Composer upgrade or a src/ reference the rewrite missed.
  run('php', [path.join(root, 'scripts', 'check-scoped.php'), 'LoopressVendor', stageDir], stageDir)
  // And that the scoped vendor works alone, with no other plugin around to mask a mistake (a
  // shared class prefixed by accident only shows on a site where nothing else declares it).
  const shipsComposer = !flavor.fullOnlyComposerPackages.includes('composer/composer')
  run('php', [path.join(root, 'scripts', 'smoke-scoped.php'), 'LoopressVendor', stageDir, ...(shipsComposer ? ['--composer'] : [])], stageDir)

  // 5b. Block direct HTTP access to the bundled vendor/. wp-content/ is under the public
  // webroot, so without this vendor/composer/installed.json and installed.php hand the full
  // dependency tree and exact versions to anyone who requests them (CVE targeting), and the
  // other vendor PHP files are reachable too. Nothing in a --no-dev tree is meant to be
  // served to a browser (every file is require()d server-side), so deny the whole subtree.
  // Apache/LiteSpeed only; nginx ignores .htaccess and needs an equivalent server-block
  // rule. Same defence as src/Apps/Infrastructure/AppsDirectory.
  const vendorDir = path.join(stageDir, 'vendor')
  fs.writeFileSync(
    path.join(vendorDir, '.htaccess'),
    [
      '# Loopress: bundled Composer dependencies, not meant to be reached over HTTP.',
      '<IfModule mod_authz_core.c>',
      '  Require all denied',
      '</IfModule>',
      '<IfModule !mod_authz_core.c>',
      '  Order allow,deny',
      '  Deny from all',
      '</IfModule>',
      '',
    ].join('\n'),
  )
  fs.writeFileSync(path.join(vendorDir, 'index.php'), '<?php\n// Silence is golden.\n')

  // 6. Frontend: built in the real project (real node_modules), then copied into the
  // stage. The light entry point never imports frontend/dependencies/, so its bundle
  // carries no Composer UI code. Both editions' entry files are named index.tsx (in
  // their own frontend/full/ or frontend/light/ folder); wp-scripts derives the output
  // name from the entry file's basename without its extension, so it always writes
  // build/index.js regardless of which one was just built: the shared PHP
  // (AdminPageModule) hardcodes that exact path, and testing either edition against
  // the plugin's live source (not a packaged zip) is just a matter of building or
  // watching the entry you want last, see package.json's dev:light/dev:full.
  const wpScripts = path.join(root, 'node_modules', '.bin', 'wp-scripts')
  run(wpScripts, ['build', flavor.frontendEntry], root)
  fs.mkdirSync(path.join(stageDir, 'build'), { recursive: true })
  // The bundle's __() calls carry the same 'loopress' placeholder: wp_set_script_translations()
  // and translate.wordpress.org read the edition's own domain from them.
  fs.writeFileSync(
    path.join(stageDir, 'build', 'index.js'),
    rewriteTextDomain(fs.readFileSync(path.join(root, 'build', 'index.js'), 'utf8'), flavor.textDomain),
  )
  fs.copyFileSync(
    path.join(root, 'build', 'index.asset.php'),
    path.join(stageDir, 'build', 'index.asset.php'),
  )

  // 7. assets/ (logo etc.), generated by the `prebuild` script into the real project dir.
  fs.cpSync(path.join(root, 'assets'), path.join(stageDir, 'assets'), { recursive: true })

  // 8. package.json driving `wp-scripts plugin-zip` (zip name + root folder = "name" field,
  // file list = "files" field). Mirrors the old prepack/postpack package.json renaming
  // dance, but scoped to the stage instead of mutating the real package.json in place.
  fs.writeFileSync(
    path.join(stageDir, 'package.json'),
    JSON.stringify(
      {
        name: flavor.zipName,
        version: pkg.version,
        files: [
          'assets',
          'build',
          'src',
          'vendor',
          'composer.json',
          'loopress.php',
          'readme.txt',
          ...(flavor.includeUninstall ? ['uninstall.php'] : []),
        ],
      },
      null,
      4,
    ),
  )

  // 9. Zip, then move it next to the other build artifacts at the project root (where CI
  // and the release workflow expect it).
  run(wpScripts, ['plugin-zip'], stageDir)
  fs.copyFileSync(
    path.join(stageDir, `${flavor.zipName}.zip`),
    path.join(root, `${flavor.zipName}.zip`),
  )

  const zipPath = path.join(root, `${flavor.zipName}.zip`)
  console.log(`\n${flavor.zipName}.zip ready at ${zipPath}`)
}

module.exports = { deriveFullOnlyFeatures, stampRelease, rewriteTextDomain }
