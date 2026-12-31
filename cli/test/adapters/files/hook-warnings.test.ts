import {describe, expect, it} from 'vitest'

import {emptyFilterWarnings, idleHookWarnings, routePermissionWarnings, securityHookWarnings} from '../../../src/adapters/files/hook-warnings.js'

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

describe('emptyFilterWarnings', () => {
  const filter = (body: string, attribute = "#[Filter('the_title')]") =>
    `<?php\ndeclare(strict_types=1);\nuse Loopress\\Hooks\\Attribute\\{Action, Filter};\nclass A {\n${attribute}\npublic function title(string $title) {\n${body}\n}\npublic function other() { return 1; }\n}\n`

  it.each([
    'echo esc_html($title);',
    'if (is_admin()) { return; } echo $title;',
    '$f = function () { return 1; }; $f();',
    '$o = new class { function a() { return 1; } };',
    'if ($title === "") { throw new Exception("empty"); } echo "{$title}";',
    'if ($title === "") throw new Exception("empty"); echo $title;',
    'if ($title === "") { exit; } elseif (is_admin()) { exit; } echo $title;',
    '$title ?? throw new Exception("empty"); echo $title;',
    'try { throw new Exception("a"); } catch (Exception $e) { echo $title; }',
    '$f = fn () => yield $title; echo $title;',
    '$f = fn () => throw new Exception("unused"); echo $title;',
  ])('warns for %s', (body) => {
    expect(emptyFilterWarnings('titles', filter(body))).toEqual([expect.stringContaining("hooks/titles.php: title() is a filter on 'the_title' but returns nothing")])
  })

  it.each([
    'return $title;',
    'if (is_admin()) { return $title . "{$title}"; }',
    '$f = function () { return; }; return $f;',
    'yield $title;',
    "throw new Exception('refused');",
    'wp_safe_redirect("/"); exit;',
    'try { throw new Exception("a"); } finally {}',
    'try { throw new Exception("a"); } catch (Exception $e) { exit; }',
    'try { echo $title; } finally { exit; }',
    'if (is_admin()) { exit; } else { throw new Exception("a"); }',
  ])('says nothing for %s', (body) => {
    expect(emptyFilterWarnings('titles', filter(body))).toEqual([])
  })

  it('names the hook only when it is a plain string', () => {
    expect(emptyFilterWarnings('a', filter('echo 1;', "#[Filter(priority: 5, hook: 'the_content')]"))).toEqual([expect.stringContaining("title() is a filter on 'the_content' but")])
    expect(emptyFilterWarnings('a', filter('echo 1;', '#[Filter(self::HOOK)]'))).toEqual([expect.stringContaining('title() is a filter but')])
  })

  it('leaves actions, other attributes and unreadable files alone', () => {
    expect(emptyFilterWarnings('a', filter('echo 1;', "#[Action('init')]"))).toEqual([])
    expect(emptyFilterWarnings('a', filter('echo 1;', String.raw`#[\Acme\Filter('x')]`))).toEqual([])
    expect(emptyFilterWarnings('a', "<?php\n#[Filter('x')")).toEqual([])
  })
})

describe('routePermissionWarnings', () => {
  const route = (members: string, before = '', heritage = '') =>
    `<?php\ndeclare(strict_types=1);\nuse Loopress\\Api\\Attribute\\Permission;\nuse Loopress\\Api\\Attribute\\Permission as P;\n${before}\nfinal class Stock${heritage} {\n${members}\n}\n`

  it('warns for each verb nobody said who can call', () => {
    const warnings = routePermissionWarnings('stock', route('#[Permission(public: true)]\npublic function get(): array { return []; }\nfunction post(): array { return []; }\npublic function delete(): array { return []; }'))
    expect(warnings).toEqual([
      expect.stringContaining('routes/stock.php: post() does not say who can call it, so only administrators can.'),
      expect.stringContaining('routes/stock.php: delete() does not say'),
    ])
  })

  it.each([
    ['not imported', '<?php\nclass Stock {\n#[Permission(public: true)]\npublic function get() {}\n}'],
    ['of another library', '<?php\nuse Acme\\Permission;\nclass Stock {\n#[Permission(public: true)]\npublic function get() {}\n}'],
  ])('warns for a #[Permission] %s, which the plugin ignores', (_case, content) => {
    expect(routePermissionWarnings('stock', content)).toEqual([expect.stringContaining('with `use Loopress\\Api\\Attribute\\Permission;` above the class.')])
  })

  it.each([
    ['a fully qualified attribute', '<?php\nclass Stock {\n#[\\Loopress\\Api\\Attribute\\Permission(public: true)]\npublic function get() {}\n}'],
    ['a class attribute', route('public function get() {}', "#[Permission(capability: 'edit_posts')]")],
    ['an aliased attribute', route('#[P(public: true)]\npublic function get() {}')],
    ['a permission() method', route('public function get() {}\npublic function permission(): bool { return true; }')],
    ['no public verb', route('private function get() {}\npublic function headers() {}')],
    ['a parent class', route('public function get() {}', '', ' extends Base')],
    ['a trait', route('use Guarded;\npublic function get() {}')],
    ['a file that cannot be read', '<?php class {'],
  ])('says nothing for %s', (_case, content) => {
    expect(routePermissionWarnings('stock', content)).toEqual([])
  })
})
