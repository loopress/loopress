import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deriveFullOnlyFeatures, rewriteTextDomain, stampRelease } from './build-flavor.cjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('deriveFullOnlyFeatures', () => {
  it('with the Light features of Plugin.php, matches the src/*/Feature.php directories present on disk', () => {
    const featureDirsOnDisk = fs
      .readdirSync(path.join(root, 'src'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => fs.existsSync(path.join(root, 'src', entry.name, 'Feature.php')))
      .map((entry) => entry.name)
      .sort()
    const plugin = fs.readFileSync(path.join(root, 'src', 'Plugin.php'), 'utf8')
    const lightFeatures = [...plugin.matchAll(/^ {8}([A-Za-z]+)\\Feature::class,$/gm)].map((m) => m[1])
    const fullFeatures = deriveFullOnlyFeatures(root)

    expect(lightFeatures.filter((feature) => fullFeatures.includes(feature))).toEqual([])
    expect([...lightFeatures, ...fullFeatures].sort()).toEqual(featureDirsOnDisk)
  })
})

describe('stampRelease', () => {
  it('turns the source checkout flag off and names the edition in the real loopress.php', () => {
    const stamped = stampRelease(fs.readFileSync(path.join(root, 'loopress.php'), 'utf8'), 'Loopress Light')

    expect(stamped).toContain("define('LOOPRESS_SOURCE_CHECKOUT', false);")
    expect(stamped).not.toContain("define('LOOPRESS_SOURCE_CHECKOUT', true);")
    expect(stamped).toContain(' * Plugin Name: Loopress Light\n')
    expect(stamped).not.toContain('Loopress Dev')
  })

  it('fails the build when the flag line is missing', () => {
    expect(() => stampRelease('<?php\n * Plugin Name: Loopress Dev\n', 'Loopress Full')).toThrow('LOOPRESS_SOURCE_CHECKOUT')
  })

  it('fails the build when the source name line is missing', () => {
    expect(() => stampRelease("<?php\ndefine('LOOPRESS_SOURCE_CHECKOUT', true);\n", 'Loopress Full')).toThrow('Loopress Dev')
  })
})

describe('rewriteTextDomain', () => {
  it('rewrites the domain argument of PHP and minified JS translation calls', () => {
    const php = "__('Hi', 'loopress');\nesc_html__(\n    'Two',\n    'loopress'\n);\n_n('%d a', '%d b', $n, 'loopress'),"
    expect(rewriteTextDomain(php, 'loopress-light')).toBe(
      "__('Hi', 'loopress-light');\nesc_html__(\n    'Two',\n    'loopress-light'\n);\n_n('%d a', '%d b', $n, 'loopress-light'),",
    )
    expect(rewriteTextDomain('(0,r.__)("Hi","loopress"),(0,r._n)("a","b",n,"loopress")', 'loopress-full')).toBe(
      '(0,r.__)("Hi","loopress-full"),(0,r._n)("a","b",n,"loopress-full")',
    )
  })

  it('leaves every other loopress literal alone', () => {
    const source = "add_menu_page('Loopress', 'Loopress', 'manage_options', 'loopress', [$this, 'x']);\n$a = ['loopress' => 1, 'id' => 'loopress'];\nif(\"loopress\"===e.source)"
    expect(rewriteTextDomain(source, 'loopress-light')).toBe(source)
  })

  it('leaves no placeholder domain in the real loopress.php', () => {
    const entry = rewriteTextDomain(fs.readFileSync(path.join(root, 'loopress.php'), 'utf8'), 'loopress-light')
    expect(entry).not.toMatch(/,\s*'loopress'\s*\)/)
    expect(entry).toContain("'loopress-light'")
  })
})
