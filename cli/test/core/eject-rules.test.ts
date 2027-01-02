import type * as fsPromises from 'node:fs/promises'

import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {ejectHookFile, type EjectPlan, php, planEject} from '../../src/core/eject.js'

// A file the machine cannot read, whatever the user the tests run as.
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>()
  return {
    ...fs,
    async readFile(...args: Parameters<typeof fs.readFile>) {
      if (typeof args[0] === 'string' && args[0].includes('unreadable')) throw new Error('EACCES: permission denied')
      return fs.readFile(...args)
    },
  }
})

const hook = (body: string, before = ''): string => `<?php\n${before}class Shop {\n${body}\npublic function run(): void {}\n}\n`
const bindingsOf = (attributes: string) => ejectHookFile('shop', hook(attributes)).bindings

describe('ejectHookFile, attribute arguments', () => {
  it.each([
    ["#[Action('a,b')]", {acceptedArgs: 1, hook: 'a,b', kind: 'action', method: 'run', priority: 10}],
    [`#[Action("it's, here", 5)]`, {acceptedArgs: 1, hook: "it's, here", kind: 'action', method: 'run', priority: 5}],
    [`#[Action('say "a, b"', 5)]`, {acceptedArgs: 1, hook: 'say "a, b"', kind: 'action', method: 'run', priority: 5}],
    ["#[Action('v2_ready', -5, )]", {acceptedArgs: 1, hook: 'v2_ready', kind: 'action', method: 'run', priority: -5}],
    ["#[Action('init', acceptedArgs: 0)]", {acceptedArgs: 0, hook: 'init', kind: 'action', method: 'run', priority: 10}],
    ["#[Filter('the_title', acceptedArgs: 0, onError: 'catch')]", {acceptedArgs: 1, hook: 'the_title', kind: 'filter', method: 'run', priority: 10}],
    ["#[Filter('the_title', acceptedArgs: 0, onError: 'throw')]", {acceptedArgs: 0, hook: 'the_title', kind: 'filter', method: 'run', priority: 10, rethrow: true}],
    ["#[Cron('daily', 'shop_clean')]", {acceptedArgs: 0, hook: 'shop_clean', kind: 'cron', method: 'run', priority: 10, recurrence: 'daily'}],
  ])('reads %s', (attribute, binding) => {
    expect(bindingsOf(attribute)).toEqual([binding])
  })

  it.each([
    ["#[Action('init', self::LATE )]", 'attribute argument "self::LATE" is not a plain string or integer'],
    ["#[Action('init', when: 5)]", '#[Action] on run(): unknown argument "when"'],
    ["#[Cron('daily', 'clean', 5)]", '#[Cron] on run(): unknown argument "2"'],
    ["#[Cron(hook: 'clean')]", '#[Cron] on run(): no recurrence'],
    ['#[Action(5)]', '#[Action] on run(): no hook name'],
    ['#[Filter()]', '#[Filter] on run(): no hook name'],
    ["#[Action('init', onError: 'log')]", "#[Action] on run(): onError must be 'catch' or 'throw'"],
    ["#[Filter('init', onError: 1)]", "#[Filter] on run(): onError must be 'catch' or 'throw'"],
  ])('refuses %s', (attribute, message) => {
    expect(() => bindingsOf(attribute)).toThrow(new Error(message))
  })

  it('keeps the first attribute of each kind on a method', () => {
    expect(bindingsOf("#[Action('init')]\n#[Action('wp')]\n#[Filter('the_title')]").map(({hook: name, kind}) => [kind, name])).toEqual([
      ['action', 'init'],
      ['filter', 'the_title'],
    ])
  })

  it('does not bind a later method to the attributes of an earlier one', () => {
    const raw = "<?php\nclass Shop {\n#[Action('init')]\npublic function a(): void {}\npublic function b(): void {}\n}\n"

    expect(ejectHookFile('shop', raw).bindings.map(({method}) => method)).toEqual(['a'])
  })

  it.each(["#[Action('wp')] public function late(): void {}", "#[  Filter('the_title')]\npublic function late(): void {}"])('reads an attribute that is not written the usual way: %s', (line) => {
    expect(bindingsOf(`${line}\n#[Action('init')]`).map(({method}) => method)).toEqual(['late', 'run'])
  })

  it('refuses a file that names a Loopress class anywhere else, a comment included', () => {
    expect(() => bindingsOf(String.raw`// We use \Loopress\Mailer` + "\n#[Action('init')]")).toThrow('uses Loopress classes other than the hook attributes')
  })

  it('names the class with its namespace, whatever the indentation', () => {
    const attribute = "#[Action('init')]"

    expect(ejectHookFile('shop', hook(attribute)).className).toBe(String.raw`\Shop`)
    expect(ejectHookFile('shop', `<?php\n  namespace Acme;\n  class Shop {\n  ${attribute}\n  public function run(): void {}\n}\n`).className).toBe(String.raw`\Acme\Shop`)
  })
})

describe('ejectHookFile, attributes anywhere in the source', () => {
  // The class body once ejected, with the bindings as `kind hook method`.
  const eject = (body: string, uses = ''): {bindings: string[]; body: string} => {
    const {bindings, content} = ejectHookFile('shop', `<?php\n${uses}class Shop {\n${body}\n}\n`)
    return {
      bindings: bindings.map(({hook: name, kind, method}) => `${kind} ${name} ${method}`),
      body: content.slice(content.indexOf('class Shop {\n') + 'class Shop {\n'.length, content.lastIndexOf('\n}')),
    }
  }

  it.each([
    ['a group of hook attributes', "  #[Action('init'), Filter('the_title')]\n  public function a() {}", ['action init a', 'filter the_title a'], '  public function a() {}'],
    ['an attribute on several lines', "  #[\n    Action( // when\n      'init',\n      priority: 5,\n    ),\n  ]\n  public function a() {}", ['action init a'], '  public function a() {}'],
    ['two groups on one line', "  #[Action('init')] #[Cron('daily', 'x')]\n  public function a() {}", ['action init a', 'cron x a'], '  public function a() {}'],
    ['an attribute on the line of its method', "  #[Action('init')] public function a() {}", ['action init a'], '  public function a() {}'],
    ['a hook attribute before another one', "  #[Action('init'), Other(['x'])]\n  public function a() {}", ['action init a'], "  #[Other(['x'])]\n  public function a() {}"],
    ['a hook attribute after another one', "  #[Other(['x']), Action('init')]\n  public function a() {}", ['action init a'], "  #[Other(['x'])]\n  public function a() {}"],
    ['hook attributes around another one', "  #[Action('init'), Other, Filter('x'), Cron('daily', 'y')]\n  public function a() {}", ['action init a', 'filter x a', 'cron y a'], '  #[Other]\n  public function a() {}'],
    ['a protected method', "  #[Action('init')]\n  public function a() {}\n  #[Action('wp')] protected function b() {}", ['action init a'], '  public function a() {}\n  protected function b() {}'],
    ['Windows line endings', "  #[Action('init')]\r\n  public function a() {}\r", ['action init a'], '  public function a() {}\r'],
  ])('reads and removes %s', (_what, body, bindings, left) => {
    expect(eject(body)).toEqual({bindings, body: left})
  })

  it('keeps comments, spacing and strings as written', () => {
    const method = `  /** Doc é 😀 */\n%s  public  function a( $x,$y ) { return "#[Action('no')]"; } // end`

    expect(eject(method.replace('%s', "  #[Action('init')] // why\n")).body).toBe(method.replace('%s', '  // why\n'))
    expect(eject(method.replace('%s', "  #[Action('init')]\n")).body).toBe(method.replace('%s', ''))
  })

  it('follows the names the file imports', () => {
    const uses = String.raw`use Loopress\Hooks\Attribute\Filter as F;use Loopress\Hooks\Attribute as On; use Acme\Action;` + '\n'

    expect(eject(`#[F('the_title')]\n#[On\\Cron('daily', 'x')]\n#[Action('init')]\npublic function a() {}`, uses)).toEqual({
      bindings: ['filter the_title a', 'cron x a'],
      body: "#[Action('init')]\npublic function a() {}",
    })
  })

  it('refuses an argument that is computed', () => {
    expect(() => eject("#[Action('a' . 'b')]\npublic function a() {}")).toThrow(`attribute argument "'a' . 'b'" is not a plain string or integer`)
  })
})

describe('ejectHookFile, a file with several namespaces', () => {
  it("only follows the imports of the class's own", () => {
    const raw =
      '<?php\nnamespace Site;\nuse Loopress\\Hooks\\Attribute\\Action;\nclass Shop {\n' +
      "#[Action('init')]\npublic function run(): void {}\n}\nnamespace Other;\nuse Vendor\\Action;\n"

    expect(ejectHookFile('shop', raw).bindings).toMatchObject([{hook: 'init', method: 'run'}])
  })
})

describe('ejectHookFile, the ABSPATH guard', () => {
  it('is added when only a method checks the constant', () => {
    const raw = "<?php\nclass Shop {\n#[Action('init')]\npublic function run(): void { if (!defined('ABSPATH')) { exit; } }\n}\n"
    expect(ejectHookFile('shop', raw).content).toContain("<?php\n\ndefined('ABSPATH') || exit;\n")
  })

  it('goes before a declare(ticks=1) that follows the class', () => {
    const raw = "<?php\ndeclare(strict_types=1);\nclass Shop {\n#[Action('init')]\npublic function run(): void {}\n}\ndeclare(ticks=1);\n"
    expect(ejectHookFile('shop', raw).content).toContain("declare(strict_types=1);\n\ndefined('ABSPATH') || exit;\n")
  })

  const attribute = "#[Action('init')]"
  const guard = "defined('ABSPATH') || exit;"
  const start = (before: string, length: number): string[] => ejectHookFile('shop', hook(attribute, before)).content.split('\n').slice(0, length)

  it.each([
    ['after the opening tag', '', ['<?php', '', guard, '', 'class Shop {']],
    ['with the blank line already there', '  \n', ['<?php', '', guard, '  ', 'class Shop {']],
    ['after the declare', '  declare(strict_types=1);\n', ['<?php', '  declare(strict_types=1);', '', guard, '', 'class Shop {']],
    ['after the namespace', 'declare(strict_types=1);\nnamespace Acme;\n\n', ['<?php', 'declare(strict_types=1);', 'namespace Acme;', '', guard, '', 'class Shop {']],
  ])('goes %s', (_where, before, lines) => {
    expect(start(before, lines.length)).toEqual(lines)
  })

  it('goes after a declare written with a space', () => {
    expect(start('declare (strict_types=1);\n', 4)).toEqual(['<?php', 'declare (strict_types=1);', '', guard])
  })

  it('refuses a declare it would be inserted before', () => {
    expect(() => ejectHookFile('shop', hook(attribute, 'declare\n(strict_types=1);\n'))).toThrow('cannot add the ABSPATH guard')
  })

  it.each([`// ${guard}\n`, `const NOTE = "defined('ABSPATH')";\n`])('is added when the check is only text: %s', (before) => {
    expect(ejectHookFile('shop', hook(attribute, before)).content.split('\n', 3)[2]).toBe(guard)
  })

  it('is not added twice', () => {
    expect(start(`if (!defined('ABSPATH')) exit;\n`, 3)).toEqual(['<?php', "if (!defined('ABSPATH')) exit;", 'class Shop {'])
  })
})

describe('ejectHookFile, what it refuses to convert', () => {
  it.each(['Action', 'Filter', 'Cron'])('leaves an alias of a global %s alone', (name) => {
    const raw = `<?php\nnamespace Acme;\nuse \\${name} as Other;\nclass Shop {\n#[Other('init')]\npublic function run(): void {}\n}\n`
    expect(() => ejectHookFile('shop', raw)).toThrow('no public #[Action]')
  })

  it('leaves a global attribute alone: HookLoader does not bind it', () => {
    expect(() => bindingsOf(String.raw`#[\Action('init')]`)).toThrow('no public #[Action], #[Filter], or #[Cron] method found')
  })

  it.each([
    "<?php\nnamespace A { class Shop { #[Action('init')]\npublic function run(): void {} } }\n",
    "<?php\nnamespace A; class Shop {\n#[Action('init')]\npublic function run(): void {}\n}\n",
  ])('refuses a layout the ABSPATH guard would break: %s', (raw) => {
    expect(() => ejectHookFile('shop', raw)).toThrow('cannot add the ABSPATH guard')
  })
})

describe('php', () => {
  it('writes a missing value as null, and indents nested arrays by depth', () => {
    expect(php(undefined)).toBe('null')
    expect(php([[1]])).toBe('[\n    [\n        1,\n    ],\n]')
  })
})

describe('planEject, what it takes and leaves', () => {
  let dir: string
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(dir, path)), {recursive: true})
    writeFileSync(join(dir, path), content)
  }

  const fileOf = (plan: EjectPlan, path: string): string | undefined => plan.files.find((file) => file.path === path)?.content
  const paths = (plan: EjectPlan): string[] => plan.files.map((file) => file.path)

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-eject-rules-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('lists a hook or route file it cannot read as unsupported', async () => {
    write('hooks/broken.php', '<?php\nclass A {')
    write('routes/broken.php', '<?php\nclass A {')

    const plan = await planEject(dir, {}, 'site')

    expect(plan.unsupported).toEqual([
      expect.stringContaining('hooks/broken.php: cannot be read as PHP ('),
      expect.stringContaining('api/broken.php: cannot be read as PHP ('),
    ])
  })

  it('counts each kind in the plural', async () => {
    write('taxonomies/genre.json', '{}')
    write('taxonomies/topic.json', '{"object_type":["book"]}')
    write('composer.json', JSON.stringify({require: {'acme/a': '1', 'acme/b': '2', 'composer-plugin-api': '^2'}}))

    const plan = await planEject(dir, {}, 'site')

    expect(plan.generated).toEqual(['2 taxonomies: register_taxonomy()', '2 Composer libraries: composer.json and vendor/autoload.php'])
    expect(JSON.parse(fileOf(plan, 'composer.json') ?? '')).toMatchObject({require: {'acme/a': '1', 'acme/b': '2'}})
    expect(fileOf(plan, 'composer.json')).not.toContain('composer-plugin-api')
    expect(fileOf(plan, 'bootstrap.php')).toContain("register_taxonomy('genre', [], []);")
  })

  it('names a role without a name after its slug', async () => {
    write('roles/guest.json', '{}')

    expect(fileOf(await planEject(dir, {}, 'site'), 'bootstrap.php')).toContain("add_role('guest', 'guest', []);")
  })

  it('ships no composer.json when the project requires no library', async () => {
    write('composer.json', '{"require":{"php":">=8.1"}}')

    expect(paths(await planEject(dir, {}, 'site'))).toEqual(['site.php', 'bootstrap.php'])
  })

  it('follows rootDir for lib/ and the routes, and leaves out index.php and hidden files, in name order', async () => {
    for (const folder of ['lib', 'routes']) {
      write(`wp/${folder}/index.php`, '<?php\n')
      write(`wp/${folder}/.git/Hook.php`, '<?php\nclass Hook {}\n')
      write(`wp/${folder}/odd./a.php`, '<?php\nclass Odd {}\n')
      write(`wp/${folder}/notes.txt`, 'x')
      for (const name of ['b', 'c', 'a']) write(`wp/${folder}/${name}.php`, `<?php\nclass ${name.toUpperCase()} {}\n`)
    }

    write('wp/lib/a/z.php', '<?php\nclass Z {}\n')

    const plan = await planEject(dir, {rootDir: 'wp'}, 'site')

    expect(plan.unsupported).toEqual([])
    expect(paths(plan)).toEqual([
      'site.php',
      'bootstrap.php',
      'lib/a.php',
      'lib/a/z.php',
      'lib/b.php',
      'lib/c.php',
      'lib/odd./a.php',
      'runtime/api-attributes.php',
      'api/a.php',
      'api/b.php',
      'api/c.php',
      'api/odd./a.php',
    ])
  })

  it('leaves a shared file with no opening tag as it is, and guards an empty one', async () => {
    write('lib/plain.php', '<p>Hi</p>\n<p>Bye</p>')
    write('lib/empty.php', '<?php')
    write('lib/declared.php', "<?php\ndeclare(\nstrict_types=1\n);\n// defined('ABSPATH')\nclass A {}\n")
    write('lib/inline.php', '<?php\nnamespace LoopressLib; class I {\n}\n')
    write('lib/guarded.php', "<?php\ndefined('ABSPATH') || exit;\nclass G {}\n")

    const plan = await planEject(dir, {}, 'site')

    expect(fileOf(plan, 'lib/plain.php')).toBe('<p>Hi</p>\n<p>Bye</p>')
    expect(fileOf(plan, 'lib/empty.php')).toBe("<?php\n\ndefined('ABSPATH') || exit;\n")
    expect(fileOf(plan, 'lib/declared.php')).toBe("<?php\ndeclare(\nstrict_types=1\n);\n\ndefined('ABSPATH') || exit;\n\n// defined('ABSPATH')\nclass A {}\n")
    expect(fileOf(plan, 'lib/inline.php')).toBe('<?php\nnamespace LoopressLib; class I {\n}\n')
    expect(fileOf(plan, 'lib/guarded.php')).toBe("<?php\ndefined('ABSPATH') || exit;\nclass G {}\n")
  })

  it('counts an app folder only for a file that is not hidden', async () => {
    write('apps/shop/.git/config', '')
    expect((await planEject(dir, {}, 'site')).notes).toEqual([])

    write('apps/shop./index.html', '')
    expect((await planEject(dir, {}, 'site')).notes).toHaveLength(1)
  })

  it.each([
    ['index/list', '/index/list'],
    ['a/index/b', '/a/index/b'],
    ['a/index', '/a'],
    ['posts/[slug]', '/posts/(?P<slug>[^/]+)'],
    ['posts/x[id]', String.raw`/posts/x\[id\]`],
    ['posts/[id]x', String.raw`/posts/\[id\]x`],
  ])('routes api/%s.php to %s', async (file, route) => {
    write(`api/${file}.php`, '<?php\n  namespace Acme;\n  class Route {}\n')

    expect(fileOf(await planEject(dir, {}, 'site'), 'bootstrap.php')).toContain(String.raw`['${file}.php', 'loopress-api/v1', ${php(route)}, \Acme\Route::class],`)
  })

  it('reads a declared type only from a file of its kind at the top of its folder', async () => {
    write('cpt/book.json', '{}')
    write('cpt/readme.txt', 'x')
    write('cpt/old/film.json', '{}')
    write('hooks/readme.txt', 'x')

    const plan = await planEject(dir, {}, 'site')

    expect(plan.unsupported).toEqual([])
    expect(plan.generated).toEqual(['1 post type: register_post_type()'])
  })

  it('orders the pages by slug', async () => {
    for (const slug of ['a-b', 'b', 'a']) write(`pages/${slug}.html`, `<!--\ntitle: ${slug}\n-->\n<p></p>\n`)

    expect(paths(await planEject(dir, {}, 'site')).slice(2)).toEqual(['pages/a.html', 'pages/a-b.html', 'pages/b.html'])
  })

  it('lists every file it cannot read, with the reason', async () => {
    write('cpt/unreadable.json', '{}')
    write('hooks/unreadable.php', '')
    write('api/unreadable.php', '')
    write('pages/no_page.txt', '')

    expect((await planEject(dir, {}, 'site')).unsupported).toEqual([
      'cpt/unreadable.json: EACCES: permission denied',
      'hooks/unreadable.php: EACCES: permission denied',
      expect.stringMatching(/^pages\/.*no_page\.txt: only \.html files are allowed/u),
      'api/unreadable.php: EACCES: permission denied',
    ])
  })

  it('separates the hook files, and ends the theme CSS section where it stops', async () => {
    write('hooks/a.php', hook("#[Action('init')]"))
    write('hooks/b.php', hook("#[Action('wp')]").replace('Shop', 'Other'))
    write('theme/css/style.css', 'body{}')

    const bootstrap = fileOf(await planEject(dir, {}, 'site'), 'bootstrap.php')

    expect(bootstrap).toContain("add_editor_style('style.css');\n    }\n});\n\n// Hooks (hooks/)")
    expect(bootstrap).toMatch(/\[\$hook1, 'run'\][^\n]+\n\n[^\n]*hooks\/b\.php/u)
  })

  it('names the plugin after its slug, whatever the dashes', async () => {
    expect(fileOf(await planEject(dir, {}, 'my--site-'), 'my--site-.php')).toContain(' * Plugin Name: My Site\n')
  })
})
