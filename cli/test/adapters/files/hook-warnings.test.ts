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
})
