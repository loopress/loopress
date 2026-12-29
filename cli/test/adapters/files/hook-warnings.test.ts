import {describe, expect, it} from 'vitest'

import {idleHookWarnings, securityHookWarnings} from '../../../src/adapters/files/hook-warnings.js'

describe('securityHookWarnings', () => {
  it('warns on a Filter inside a grouped declaration', () => {
    const code = "<?php\n#[Action('init'), Filter('user_has_cap')]\npublic function caps($c) {}\n"
    expect(securityHookWarnings('caps', code)).toHaveLength(1)
  })

  it('keeps a real throw warning-free and ignores a commented one', () => {
    expect(securityHookWarnings('a', "#[Filter('user_has_cap', onError: 'throw')]\nfunction a() {}")).toEqual([])
    expect(securityHookWarnings('a', "#[Filter('user_has_cap', /* onError: 'throw' */)]\nfunction a() {}")).toHaveLength(1)
  })
})

describe('securityHookWarnings, where the attribute is', () => {
  const inClass = (attribute: string, method = 'public function caps($c) {}') => `<?php\nclass A {\n${attribute}\n${method}\n}\n`

  it.each([
    "#[Other(['x']), Filter('user_has_cap')]",
    "#[Other(fn() => [1, 2]), Filter(priority: 5, hook: 'user_has_cap')]",
    "#[\n  Filter(\n    'user_has_cap', // ]\n  ),\n]",
    "#[Filter('user_has_cap', 10, 1, 'catch')]",
  ])('warns for %s', (attribute) => {
    expect(securityHookWarnings('a', inClass(attribute))).toEqual([expect.stringContaining("hooks/a.php: caps() is on the security hook 'user_has_cap'")])
  })

  it.each([
    "#[Other(['x']), Filter('user_has_cap', onError: 'throw')]",
    "#[Filter('user_has_cap', 10, 1, 'throw')]",
    "#[Filter('the_title'), Other('user_has_cap')]",
    "#[Filter('user_' . 'has_cap')]",
    "const DOC = \"#[Filter('user_has_cap')]\";",
  ])('says nothing for %s', (attribute) => {
    expect(securityHookWarnings('a', inClass(attribute))).toEqual([])
  })

  it('names the method, whatever stands between it and the attribute', () => {
    const between = "#[Filter('user_has_cap')]\n#[Other(function () {})]"
    expect(securityHookWarnings('a', inClass(between, 'final public static function &list() {}'))[0]).toContain(' list() is on')
    expect(securityHookWarnings('a', "<?php\n#[Filter('user_has_cap')]")[0]).toContain(' a method() is on')
  })
})

describe('idleHookWarnings', () => {
  const hook = (use: string, attribute: string) => `<?php\n\ndeclare(strict_types=1);\n${use}\nfinal class Notice {\n    ${attribute}\n    public function show(): void {}\n}\n`

  it('warns when the file imports no Loopress attribute, with the line to add', () => {
    const warnings = idleHookWarnings('vat-notice', hook('', "#[Action('wp_footer')]"))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('hooks/vat-notice.php: #[Action] is not imported, so nothing in the file will run for it')
    expect(warnings[0]).toContain(String.raw`use Loopress\Hooks\Attribute\Action;`)
  })

  it('says nothing for a class without a hook attribute', () => {
    expect(idleHookWarnings('a', hook('', ''))).toEqual([])
    expect(idleHookWarnings('a', hook('', '#[Deprecated]'))).toEqual([])
  })

  it.each([
    [String.raw`use Loopress\Hooks\Attribute\Action;`, "#[Action('init')]"],
    [String.raw`use Loopress\Hooks\Attribute\{Action, Filter};`, "#[Filter('the_title')]"],
    [String.raw`use Loopress\Hooks\Attribute as On;`, String.raw`#[On\Cron('daily')]`],
    [String.raw`use Loopress\Hooks;`, String.raw`#[Hooks\Attribute\Action('init')]`],
    ['', String.raw`#[\Loopress\Hooks\Attribute\Action('init')]`],
  ])('says nothing for %s %s', (use, attribute) => {
    expect(idleHookWarnings('a', hook(use, attribute))).toEqual([])
  })

  it.each(["// #[Action('init')]", "# #[Action('init')]", "/* #[Action('init')] */", "$doc = \"#[Action('init')]\";"])('says nothing for %s', (line) => {
    expect(idleHookWarnings('a', hook('', line))).toEqual([])
  })

  it('checks the import of each attribute the file uses', () => {
    const warnings = idleHookWarnings('a', hook(String.raw`use Loopress\Hooks\Attribute\Filter;`, "#[Action('init'), Filter('the_title')]"))
    expect(warnings).toEqual([expect.stringContaining('#[Action] is not imported')])
  })

  it('reads a grouped import with a shorter prefix', () => {
    expect(idleHookWarnings('a', hook(String.raw`use Loopress\{Hooks\Attribute\Action};`, "#[Action('init')]"))).toEqual([])
  })

  it('finds an attribute after another one with an array argument', () => {
    expect(idleHookWarnings('a', hook('', "#[Other([1]), Filter('init')]"))).toEqual([expect.stringContaining('#[Filter] is not imported')])
  })

  it.each([
    [String.raw`use Loopress\Hooks\Attribute\{Action as On, Filter,};`, "#[On('init'), Filter('x')]", 0],
    [String.raw`use Foo\{Bar, Baz as Action};`, "#[Action('init')]", 1],
    [String.raw`use Foo\Bar, Loopress\Hooks\Attribute\Action;`, "#[Action('init')]", 0],
    ['', "public function b() { return function () use ($a) {}; }\n#[Action('init')]", 1],
  ])('reads the imports of %s for %s', (use, attribute, count) => {
    expect(idleHookWarnings('a', hook(use, attribute))).toHaveLength(count)
  })

  it('does not take a trait adaptation for an import', () => {
    const file = `<?php\nuse Loopress\\Hooks\\Attribute\\Action;\nclass Notice {\n    use Shared { boot as Action; }\n    #[Action('wp_footer')]\n    public function show(): void {}\n}\n`
    expect(idleHookWarnings('a', file)).toEqual([])
  })
})
