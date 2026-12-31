import {Buffer} from 'node:buffer'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, sep} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {configManager} from '../../src/config/project-config.manager.js'
import {RESOURCE_IDS} from '../../src/core/resource-selection.js'
import {validateLocal} from '../../src/core/validate-local.js'
import {makeEnv} from '../helpers/project-fixtures.js'

let dir: string

function write(relPath: string, content: string): void {
  const full = join(dir, relPath)
  mkdirSync(join(full, '..'), {recursive: true})
  writeFileSync(full, content)
}

describe('validateLocal', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-validate-'))
    vi.restoreAllMocks()
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('reports no problems for an empty project', async () => {
    const result = await validateLocal(dir)

    expect(result.valid).toBe(true)
    expect(result.problems).toEqual([])
  })

  it('warns about an exclude glob matching no file, without failing', async () => {
    write('cpt/games.json', '{}')
    write('theme/templates/single-games.html', '<!-- wp:paragraph /-->')
    write(
      'loopress.json',
      JSON.stringify({environments: {production: {exclude: ['cpt/games.json', 'theme/templates/*-games.html', 'hooks/typo.php']}}}),
    )

    const result = await validateLocal(dir)

    expect(result.valid).toBe(true)
    expect(result.warnings).toEqual([{file: 'loopress.json', message: 'environments.production.exclude: "hooks/typo.php" matches no file'}])
  })

  it('warns about a loopress.json key the CLI never reads, without failing', async () => {
    write('loopress.json', JSON.stringify({$schema: 'x', hookDir: 'code', hooksDir: 'code', rootDir: '.'}))

    const result = await validateLocal(dir)

    expect(result.valid).toBe(true)
    expect(result.warnings).toEqual([{file: 'loopress.json', message: expect.stringMatching(/^unknown key "hooksDir", ignored\. Known keys: rootDir, .*\bhookDir\b/u)}])
  })

  it('warns about a hook that registers nothing, without failing', async () => {
    write('hooks/notice.php', "<?php\ndeclare(strict_types=1);\nfinal class Notice {\n    #[Action('init')]\n    public function run(): void {}\n}\n")

    const result = await validateLocal(dir)

    expect(result.valid).toBe(true)
    expect(result.warnings).toEqual([{file: join(dir, 'hooks/notice.php'), message: expect.stringContaining('nothing in the file will run')}])
  })

  it('warns about a filter that returns nothing and a route open to nobody but administrators, without failing', async () => {
    write('hooks/title.php', "<?php\ndeclare(strict_types=1);\nuse Loopress\\Hooks\\Attribute\\Filter;\nfinal class Title {\n    #[Filter('the_title')]\n    public function run(string $title): void { echo $title; }\n}\n")
    write('routes/stock.php', '<?php\ndeclare(strict_types=1);\nfinal class Stock {\n    public function get(): array { return []; }\n}\n')

    const result = await validateLocal(dir)

    expect(result.valid).toBe(true)
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings).toContainEqual({file: join(dir, 'hooks/title.php'), message: expect.stringContaining('returns nothing')})
    expect(result.warnings).toContainEqual({file: join(dir, 'routes/stock.php'), message: expect.stringContaining('only administrators can')})
  })

  it('reports a malformed environments entry as a problem', async () => {
    write('loopress.json', JSON.stringify({environments: {production: {exclude: 'cpt/games.json'}}}))

    const result = await validateLocal(dir)

    expect(result.problems).toContainEqual({
      file: 'loopress.json',
      message: 'environments.production must be an object with an optional "exclude" list of glob strings',
    })
  })

  it('passes a well formed tree', async () => {
    write('composer.json', JSON.stringify({require: {php: '^8.1'}}))
    write('acf/group_1.json', JSON.stringify({key: 'group_1'}))
    write('forms/5-contact.json', JSON.stringify({id: 5, title: 'Contact'}))
    write('snippets/7-x.php', '<?php echo 1;')
    write('snippets/7-x.json', JSON.stringify({id: 7, type: 'php'}))
    write('api/ping.php', '<?php\ndeclare(strict_types=1);')
    write('hooks/cleanup.php', '<?php\ndeclare(strict_types=1);\nfinal class Cleanup {}')

    const result = await validateLocal(dir)

    expect(result).toMatchObject({valid: true, problems: []})
    // One check per: loopress.json, composer.json, acf, form (1 each), snippets (code +
    // sidecar = 2), api, hooks. Exact count, not just >0, so a miscounted resource is caught.
    expect(result.checked).toBe(8)
  })

  it('checks JSON files nested in resource subdirectories (acf/<type>/)', async () => {
    write('acf/field-groups/group_1.json', '{not json')
    write('acf/taxonomies/genre.json', JSON.stringify({key: 'genre'}))

    const result = await validateLocal(dir)

    expect(result.checked).toBe(3)
    expect(result.problems).toEqual([
      {file: join(dir, 'acf', 'field-groups', 'group_1.json'), message: expect.stringContaining('not valid JSON')},
    ])
  })

  it('checks pattern files like pattern push, and role files like role push', async () => {
    write('patterns/hero.html', '<!--\ntitle: Hero\n-->\n<p>Hi</p>')
    write('patterns/bad.html', '<!--\ninserter: maybe\n-->\n')
    write('patterns/notes.txt', 'draft')
    write('roles/client.json', JSON.stringify({capabilities: {read: true}}))
    write('roles/editor.json', JSON.stringify({grant: ['edit_places']}))
    write('roles/author.json', JSON.stringify({capabilities: {read: true}, grant: ['x']}))
    write('roles/subscriber.json', JSON.stringify({grant: [1]}))
    write('roles/shop.json', JSON.stringify({grant: ['x'], name: 'Shop'}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      {file: join(dir, 'roles', 'author.json'), message: expect.stringContaining('"capabilities" is not allowed on a built-in role')},
      {file: join(dir, 'roles', 'client.json'), message: '"name" must be a non-empty string'},
      {file: join(dir, 'roles', 'shop.json'), message: expect.stringContaining('"grant" only works on a built-in role')},
      {file: join(dir, 'roles', 'subscriber.json'), message: '"grant" must be a list of capability names'},
      {file: join(dir, 'patterns', 'bad.html'), message: '"inserter" must be "true" or "false", got "maybe"'},
      {file: join(dir, 'patterns', 'notes.txt'), message: expect.stringContaining('only .html files')},
    ])
  })

  it('flags a misspelled key in a menu or a Global Styles file', async () => {
    write('menus/main.json', JSON.stringify({itmes: [], name: 'Main', slug: 'main'}))
    write('menus/empty.json', JSON.stringify({items: [], name: 'Empty', slug: 'empty'}))
    write('menus/menu-locations.json', JSON.stringify({primary: 'main'}))
    write('theme/tt4-global-styles.json', JSON.stringify({settings: {}, stlyes: {}}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      {file: join(dir, 'theme', 'tt4-global-styles.json'), message: expect.stringContaining('unknown key: "stlyes"')},
      {file: join(dir, 'menus', 'main.json'), message: expect.stringContaining('unknown key: "itmes"')},
    ])
  })

  it('checks tracked option files have a name, an autoload and a value', async () => {
    write('options/blogname.json', JSON.stringify({autoload: 'on', name: 'blogname', value: 'Acme'}))
    write('options/broken.json', JSON.stringify({autoload: 'on', name: 'broken'}))
    write('theme/twentytwentyfive.json', '"not an object"')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      {file: join(dir, 'theme', 'twentytwentyfive.json'), message: 'expected a JSON object'},
      {file: join(dir, 'options', 'broken.json'), message: 'missing a "value" field'},
    ])
  })

  it('ignores stray non-.json files in resource dirs and non-.php files in api/hooks', async () => {
    write('acf/notes.txt', 'not json, not counted')
    write('acf/group_1.json', JSON.stringify({key: 'group_1'}))
    write('api/README.md', 'notes, not a route file')
    write('api/ping.php', '<?php\ndeclare(strict_types=1);\nfinal class Ping {}')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([])
    expect(result.checked).toBe(3) // loopress.json + acf/group_1.json + api/ping.php
  })

  it('reports its problems in the push order, RESOURCE_IDS', async () => {
    const dirs = {acf: 'acf', cpt: 'cpt', form: 'forms', menu: 'menus', meta: 'meta', option: 'options', taxonomy: 'taxonomies'}
    for (const folder of Object.values(dirs)) write(`${folder}/1-x.json`, '{ not json')

    const result = await validateLocal(dir)

    const reported = result.problems.map((problem) => Object.entries(dirs).find(([, folder]) => problem.file.includes(join(dir, folder) + sep))?.[0])
    const expected = RESOURCE_IDS.filter((id) => Object.keys(dirs).includes(id))
    expect(reported).toEqual(expected)
  })

  it('flags a resource JSON file that is not valid JSON', async () => {
    write('forms/5-contact.json', '{ not json')

    const result = await validateLocal(dir)

    expect(result.valid).toBe(false)
    expect(result.problems).toEqual([
      expect.objectContaining({file: join(dir, 'forms', '5-contact.json'), message: expect.stringContaining('not valid JSON')}),
    ])
  })

  it('flags a resource JSON file that is not an object', async () => {
    write('acf/field-groups.json', '[1, 2, 3]')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: join(dir, 'acf', 'field-groups.json'), message: 'expected a JSON object'}),
    ])
  })

  it('flags a resource JSON file that is null or a scalar, not just an array', async () => {
    write('acf/a.json', 'null')
    write('forms/b.json', '"just a string"')

    const result = await validateLocal(dir)

    const flagged = result.problems.filter((p) => p.message === 'expected a JSON object').map((p) => p.file)
    expect(flagged).toEqual(expect.arrayContaining([join(dir, 'acf', 'a.json'), join(dir, 'forms', 'b.json')]))
    expect(result.problems).toHaveLength(2)
  })

  it('flags a snippet sidecar with an unknown type and a non-integer id', async () => {
    write('snippets/7-x.php', '<?php')
    write('snippets/7-x.json', JSON.stringify({id: 'nope', type: 'ruby'}))

    const result = await validateLocal(dir)

    const messages = result.problems.map((p) => p.message)
    expect(messages).toContain('"type": "ruby" is not one of css, html, js, php, text')
    expect(messages).toContain('"id" must be an integer')
  })

  it('flags a snippet and a block file that are not UTF-8', async () => {
    const latin1 = Buffer.from('<?php // caf\u{E9}', 'latin1')
    write('snippets/7-x.php', '')
    write('blocks/hero/block.json', JSON.stringify({name: 'loopress/hero'}))
    write('blocks/hero/render.php', '')
    writeFileSync(join(dir, 'snippets/7-x.php'), latin1)
    writeFileSync(join(dir, 'blocks/hero/render.php'), latin1)

    const {problems} = await validateLocal(dir)

    expect(problems).toHaveLength(2)
    const all = problems.map(({file, message}) => `${file} ${message}`).join('\n')
    expect(all).toMatch(/7-x\.php": not valid UTF-8/u)
    expect(all).toMatch(/render\.php not valid UTF-8/u)
  })

  it('accepts a snippet sidecar with no type or id fields (both are optional)', async () => {
    write('snippets/8-y.php', '<?php echo 1;')
    write('snippets/8-y.json', JSON.stringify({name: 'Y'}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([])
  })

  it('surfaces a load-time skip warning and flags an unparseable snippet sidecar', async () => {
    write('snippets/9-z.php', '<?php echo 1;')
    write('snippets/9-z.json', '{ bad json')

    const result = await validateLocal(dir)

    const messages = result.problems.map((p) => p.message)
    expect(messages).toContain('not valid JSON')
    expect(messages.some((message) => message.includes('Skipping') && message.includes('9-z.json'))).toBe(true)
  })

  it('flags an empty API route file', async () => {
    write('api/ping.php', '   \n')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: join(dir, 'api', 'ping.php'), message: 'REST route file is empty'}),
    ])
  })

  // Regression: checkPhpDir() used to scan only direct entries, silently skipping a nested
  // path-param route file (invoice-pdf/[order_id].php) or hook file (content/filters.php).
  it('flags an empty nested API route file', async () => {
    write('api/invoice-pdf/[order_id].php', '   \n')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({
        file: join(dir, 'api', 'invoice-pdf', '[order_id].php'),
        message: 'REST route file is empty',
      }),
    ])
  })

  it('flags an empty hook file, top-level and nested', async () => {
    write('hooks/cleanup.php', '')
    write('hooks/content/filters.php', '   \n')

    const result = await validateLocal(dir)

    const flagged = result.problems.filter((p) => p.message === 'Hook file is empty').map((p) => p.file)
    expect(flagged).toEqual(expect.arrayContaining([join(dir, 'hooks', 'cleanup.php'), join(dir, 'hooks', 'content', 'filters.php')]))
  })

  it('flags the forbidden name of an empty hook file too', async () => {
    write('hooks/index.php', '')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      {file: join(dir, 'hooks', 'index.php'), message: 'Hook file is empty'},
      {file: join(dir, 'hooks', 'index.php'), message: expect.stringContaining('Invalid filename "index"')},
    ])
  })

  // Regression: validate passed a hook file push then rejected (no declare(strict_types=1)).
  it('runs the same checks as push on hook and route files', async () => {
    write('hooks/reading-time.php', "<?php\nadd_filter('the_content', fn ($c) => $c);")
    write('hooks/Bad_Name.php', '<?php\ndeclare(strict_types=1);')
    write('hooks/guarded.php', "<?php\ndeclare(strict_types=1);\ndefined('ABSPATH') || exit;\nfinal class Guarded {}")
    write('api/invoice-pdf/[order_id].php', '<?php\ndeclare(strict_types=1);\nfinal class InvoicePdf {}')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      {file: join(dir, 'hooks', 'Bad_Name.php'), message: expect.stringContaining('Invalid filename "Bad_Name"')},
      {file: join(dir, 'hooks', 'guarded.php'), message: expect.stringContaining('code outside the class (defined)')},
      {file: join(dir, 'hooks', 'reading-time.php'), message: expect.stringContaining('"declare(strict_types=1);" is missing')},
      {file: join(dir, 'hooks', 'reading-time.php'), message: expect.stringContaining('code outside the class (add_filter)')},
    ])
  })

  it('flags loopress.json that is not valid JSON', async () => {
    write('loopress.json', '{ oops')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'loopress.json', message: expect.stringContaining('not valid JSON')}),
    ])
  })

  it('flags loopress.json that is an array, not an object', async () => {
    write('loopress.json', '[]')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([{file: 'loopress.json', message: 'expected a JSON object'}])
  })

  it('flags a projectId that is not a configured project', async () => {
    write('loopress.json', JSON.stringify({projectId: 'ghost'}))
    vi.spyOn(configManager, 'getProject').mockReturnValue(null)

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'loopress.json', message: expect.stringContaining('not a configured project')}),
    ])
  })

  it('flags a configured project that has no environments', async () => {
    write('loopress.json', JSON.stringify({projectId: 'acme'}))
    vi.spyOn(configManager, 'getProject').mockReturnValue({addedAt: '2024-01-01', environments: {}, name: 'acme'})

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'loopress.json', message: 'project "acme" has no environments configured'}),
    ])
  })

  it('accepts a configured project that has environments', async () => {
    write('loopress.json', JSON.stringify({projectId: 'acme'}))
    vi.spyOn(configManager, 'getProject').mockReturnValue({
      addedAt: '2024-01-01',
      environments: {production: makeEnv('production')},
      name: 'acme',
    })

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([])
  })

  it('accepts a valid api.namespace', async () => {
    write('loopress.json', JSON.stringify({api: {namespace: 'my-api/v2'}}))

    expect((await validateLocal(dir)).problems).toEqual([])
  })

  it('accepts route.namespace and flags a bad one', async () => {
    write('loopress.json', JSON.stringify({route: {namespace: 'my-api/v2'}}))
    expect((await validateLocal(dir)).problems).toEqual([])

    write('loopress.json', JSON.stringify({route: {namespace: 'loopress/v1'}}))
    expect((await validateLocal(dir)).problems).toContainEqual(expect.objectContaining({message: expect.stringContaining('route.namespace')}))
  })

  it.each(['loopress/v1', 'My API'])('flags the malformed or reserved api.namespace %s', async (namespace) => {
    write('loopress.json', JSON.stringify({api: {namespace}}))

    const {problems} = await validateLocal(dir)

    expect(problems).toContainEqual(expect.objectContaining({file: 'loopress.json', message: expect.stringContaining('api.namespace')}))
  })

  it('flags an unknown key under api and a null namespace', async () => {
    write('loopress.json', JSON.stringify({api: {namesapce: 'my-api/v2'}}))
    expect((await validateLocal(dir)).problems).toContainEqual(expect.objectContaining({message: expect.stringContaining('namesapce')}))

    write('loopress.json', JSON.stringify({api: {namespace: null}}))
    expect((await validateLocal(dir)).problems).toContainEqual(expect.objectContaining({message: expect.stringContaining('api.namespace')}))
  })

  it('accepts a valid plugins object', async () => {
    write('loopress.json', JSON.stringify({plugins: {akismet: '5.3.3'}}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([])
  })

  it('flags plugins when it is null or not an object', async () => {
    write('loopress.json', JSON.stringify({plugins: null}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'loopress.json', message: '"plugins" must be an object of slug -> version string or {version, active}'}),
    ])
  })

  it('flags plugins when it is a scalar', async () => {
    write('loopress.json', JSON.stringify({plugins: 'akismet'}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'loopress.json', message: '"plugins" must be an object of slug -> version string or {version, active}'}),
    ])
  })

  it('flags a non-string value in the plugins map', async () => {
    write('loopress.json', JSON.stringify({plugins: {woocommerce: 'latest', 'contact-form-7': 5}}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'loopress.json', message: 'plugin "contact-form-7" must map to a version string or {version, active}'}),
    ])
  })

  it('accepts the {version, active} pin plugin pull writes for an inactive plugin', async () => {
    write('loopress.json', JSON.stringify({plugins: {'code-snippets': {active: false, version: 'latest'}, woocommerce: 'latest'}}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([])
  })

  it('flags a wpackagist plugin in composer.json and gives the block for loopress.json', async () => {
    write('composer.json', JSON.stringify({require: {'monolog/monolog': '^3.0', 'wpackagist-plugin/akismet': '5.3.3'}}))

    const result = await validateLocal(dir)

    expect(result.valid).toBe(false)
    expect(result.problems).toEqual([
      {file: 'composer.json', message: expect.stringContaining('"akismet": {"version": "5.3.3", "active": true}')},
    ])
  })

  it('flags composer.json that is not a JSON object', async () => {
    write('composer.json', 'null')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([{file: 'composer.json', message: 'expected a JSON object'}])
  })

  it('flags composer.json whose require section is not an object', async () => {
    write('composer.json', JSON.stringify({require: ['a/b']}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'composer.json', message: '"require" must be an object'}),
    ])
  })

  it('flags composer.json require/require-dev when null or a scalar, not just an array', async () => {
    write('composer.json', JSON.stringify({require: null, 'require-dev': 'nope'}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'composer.json', message: '"require" must be an object'}),
      expect.objectContaining({file: 'composer.json', message: '"require-dev" must be an object'}),
    ])
  })

  it('accepts composer.json with valid require/require-dev objects', async () => {
    write('composer.json', JSON.stringify({require: {php: '^8.1'}, 'require-dev': {}}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([])
  })

  it('flags composer.json that is not valid JSON', async () => {
    write('composer.json', '{ not json')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: 'composer.json', message: expect.stringContaining('not valid JSON')}),
    ])
  })

  it('honours a rootDir override when resolving resource directories', async () => {
    write('loopress.json', JSON.stringify({rootDir: 'wp'}))
    write('wp/forms/5-contact.json', '{ not json')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: join(dir, 'wp', 'forms', '5-contact.json')}),
    ])
  })

  it('honours a per-resource directory override (formDir)', async () => {
    write('loopress.json', JSON.stringify({formDir: 'custom-forms'}))
    write('custom-forms/5-contact.json', '{ not json')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({file: join(dir, 'custom-forms', '5-contact.json')}),
    ])
  })

  it('propagates a non-ENOENT error reading loopress.json', async () => {
    mkdirSync(join(dir, 'loopress.json'))

    await expect(validateLocal(dir)).rejects.toThrow()
  })

  it('counts one check per file in every declared, page and template directory', async () => {
    write('options/blogname.json', JSON.stringify({autoload: 'on', name: 'blogname', value: 'Acme'}))
    write('cpt/book.json', '{}')
    write('taxonomies/genre.json', '{}')
    write('meta/book.json', '{}')
    write('roles/client.json', JSON.stringify({name: 'Client'}))
    write('patterns/hero.html', '<p>Hi</p>')
    write('pages/about.html', '<p>About</p>')
    write('theme/templates/single.html', '<p/>')
    write('theme/parts/header.html', '<p/>')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([])
    // loopress.json, then one per file above.
    expect(result.checked).toBe(10)
  })

  it('counts and reports the problems of pages, templates and patterns', async () => {
    write('pages/notes.txt', 'x')
    write('theme/templates/notes.txt', 'x')
    write('patterns/Hero.html', '<p>Hi</p>')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      {file: join(dir, 'patterns', 'Hero.html'), message: 'the file name must be 1 to 100 lowercase letters, digits, "_" or "-"'},
      expect.objectContaining({file: join(dir, 'theme', 'templates', 'notes.txt')}),
      expect.objectContaining({file: join(dir, 'pages', 'notes.txt')}),
    ])
    expect(result.checked).toBe(4)
  })

  it.each([[null], [{version: 5}], [{active: 'yes', version: '1.0'}], [{active: true}], [[]]])('flags the plugin pin %j', async (pin) => {
    write('loopress.json', JSON.stringify({plugins: {woo: pin}}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([{file: 'loopress.json', message: 'plugin "woo" must map to a version string or {version, active}'}])
  })

  it.each([
    [{activate: false, version: '1.0'}, '"activate" (did you mean "active"?)'],
    [{verison: '1.0'}, '"verison" (did you mean "version"?)'],
    [{note: 'x', version: '1.0'}, '"note"'],
  ])('flags the unknown keys of the plugin pin %j', async (pin, keys) => {
    write('loopress.json', JSON.stringify({plugins: {woo: pin}}))

    expect((await validateLocal(dir)).problems).toEqual([
      {file: 'loopress.json', message: `plugin "woo" has unknown key(s) ${keys}: a pin is a version string or {version, active}`},
    ])
  })

  it('accepts a pin without active', async () => {
    write('loopress.json', JSON.stringify({plugins: {woo: {version: '1.0'}}}))

    expect((await validateLocal(dir)).problems).toEqual([])
  })

  it('reads the snippets from the legacy "snippetsDir" setting', async () => {
    write('loopress.json', JSON.stringify({snippetsDir: 'snips'}))
    write('snips/7-x.php', '<?php')
    write('snips/7-x.json', JSON.stringify({type: 'ruby'}))

    const result = await validateLocal(dir)

    expect(result.problems).toContainEqual({file: join(dir, 'snips', '7-x.json'), message: '"type": "ruby" is not one of css, html, js, php, text'})
  })

  it('flags a snippet sidecar that is not a JSON object', async () => {
    write('snippets/7-x.php', '<?php')
    write('snippets/7-x.json', '"x"')

    const result = await validateLocal(dir)

    expect(result.problems).toContainEqual({file: join(dir, 'snippets', '7-x.json'), message: 'expected a JSON object'})
  })

  it('reads the resource directories under rootDir, with their overrides', async () => {
    write('loopress.json', JSON.stringify({cptDir: 'types', rootDir: 'site'}))
    write('site/types/book.json', '[]')
    write('cpt/ignored.json', '[]')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([{file: join(dir, 'site', 'types', 'book.json'), message: 'expected a JSON object'}])
  })

  it('counts and checks the blocks', async () => {
    write('blocks/card/block.json', JSON.stringify({name: 'loopress/card', title: 'Card'}))
    write('blocks/card/render.php', '<?php echo 1;')

    const result = await validateLocal(dir)

    expect(result).toEqual({checked: 2, problems: [], valid: true, warnings: []})
  })

  it('reports a block problem', async () => {
    write('blocks/card/block.json', JSON.stringify({name: 'loopress/card', title: 'Card'}))

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([{file: join(dir, 'blocks', 'card'), message: 'render.php is missing'}])
  })

  it('counts a composer.json', async () => {
    write('composer.json', JSON.stringify({require: {php: '^8.1'}}))

    expect(await validateLocal(dir)).toEqual({checked: 2, problems: [], valid: true, warnings: []})
  })

  it.each([['"prod"'], ['[]']])('flags environments that is not an object: %s', async (environments) => {
    write('loopress.json', `{"environments": ${environments}}`)

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([{file: 'loopress.json', message: '"environments" must be an object of environment name -> settings'}])
    expect(result.warnings).toEqual([])
  })

  it('has nothing to warn about when no environment excludes anything', async () => {
    write('loopress.json', JSON.stringify({environments: {production: {}}}))

    expect(await validateLocal(dir)).toEqual({checked: 1, problems: [], valid: true, warnings: []})
  })

  it('warns about an exclude glob under a rootDir that does not exist', async () => {
    write('loopress.json', JSON.stringify({environments: {production: {exclude: ['cpt/*.json']}}, rootDir: 'missing'}))

    const result = await validateLocal(dir)

    expect(result.warnings).toEqual([{file: 'loopress.json', message: 'environments.production.exclude: "cpt/*.json" matches no file'}])
  })

  it.each(['node_modules', '.git'])('does not match an exclude glob against files under %s', async (skipped) => {
    write(`${skipped}/cpt/books.json`, '{}')
    write('cpt/games.json', '{}')
    write('loopress.json', JSON.stringify({environments: {production: {exclude: ['**/books.json', 'cpt/games.json']}}}))

    const result = await validateLocal(dir)

    expect(result.warnings).toEqual([{file: 'loopress.json', message: 'environments.production.exclude: "**/books.json" matches no file'}])
  })

  it('flags a pattern file name push would refuse', async () => {
    write('patterns/Bad Name.html', '<!--\ntitle: Hero\n-->\n<p>Hi</p>')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([
      expect.objectContaining({message: expect.stringContaining('the file name must be 1 to ')}),
    ])
  })

  it('names the pattern file in a pattern problem', async () => {
    write('patterns/bad.html', '<!--\ninserter: maybe\n-->\n')

    const result = await validateLocal(dir)

    expect(result.problems).toEqual([{file: join(dir, 'patterns', 'bad.html'), message: expect.any(String)}])
  })

  it.each([['"loopress-api/v1"'], ['[]']])('flags an api setting that is not an object: %s', async (api) => {
    write('loopress.json', `{"api": ${api}}`)

    expect((await validateLocal(dir)).problems).toEqual([{file: 'loopress.json', message: '"api" must be an object like {"namespace": "loopress-api/v1"}'}])
  })

  it('names every unknown key under api, singular or plural', async () => {
    write('loopress.json', JSON.stringify({api: {base: 'x'}}))
    expect((await validateLocal(dir)).problems).toEqual([{file: 'loopress.json', message: '"api" has unknown key: base (only "namespace" is supported)'}])

    write('loopress.json', JSON.stringify({api: {base: 'x', version: 2}}))
    expect((await validateLocal(dir)).problems).toEqual([{file: 'loopress.json', message: '"api" has unknown keys: base, version (only "namespace" is supported)'}])
  })

  it('accepts an api object without a namespace', async () => {
    write('loopress.json', JSON.stringify({api: {}}))

    expect((await validateLocal(dir)).problems).toEqual([])
  })
})
