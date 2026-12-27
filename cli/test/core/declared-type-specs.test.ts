import {readFileSync} from 'node:fs'
import {describe, expect, it} from 'vitest'

import {
  CPT_SPEC,
  declaredFileChecker,
  type DeclaredTypeSpec,
  fileExtension,
  formatDeclaredFile,
  formatPatternFile,
  itemEndpoint,
  META_SPEC,
  parseDeclaredArgs,
  parseDeclaredFile,
  parsePatternFile,
  PATTERN_SPEC,
  ROLE_SPEC,
  TAXONOMY_SPEC,
} from '../../src/core/declared-type-format.js'

const plain = (spec: DeclaredTypeSpec): unknown => JSON.parse(JSON.stringify(spec, (_k, v: unknown) => (typeof v === 'function' ? '[fn]' : v)))

describe('spec constants', () => {
  it('cpt', () => {
    expect(plain(CPT_SPEC)).toEqual({
      arrayArgs: {capabilities: [], labels: [], rewrite: [true, false], supports: [false], taxonomies: [], template: []},
      cliName: 'cpt',
      codeArgs: ['register_meta_box_cb', 'rest_controller_class', 'autosave_rest_controller_class', 'revisions_rest_controller_class'],
      dir: 'cpt',
      dirKind: 'cpt',
      endpoint: 'loopress/v1/post-types',
      keys: {known: expect.arrayContaining(['public', 'supports']), refuse: false},
      noun: 'post type',
      plural: 'post types',
      registeredEndpoint: 'loopress/v1/registered-post-types',
      registerFunction: 'register_post_type()',
      reservedSlugs: CPT_SPEC.reservedSlugs,
      slugMaxLength: 20,
      termArgs: [],
      title: 'Post types',
    })
  })

  it('taxonomy', () => {
    expect(plain(TAXONOMY_SPEC)).toEqual({
      arrayArgs: {capabilities: [], labels: [], object_type: [], rewrite: [true, false]},
      cliName: 'taxonomy',
      codeArgs: ['meta_box_cb', 'meta_box_sanitize_cb', 'update_count_callback', 'rest_controller_class'],
      dir: 'taxonomies',
      dirKind: 'taxonomy',
      endpoint: 'loopress/v1/taxonomies',
      keys: {known: expect.arrayContaining(['hierarchical', 'object_type']), refuse: false},
      noun: 'taxonomy',
      plural: 'taxonomies',
      registeredEndpoint: 'loopress/v1/registered-taxonomies',
      registerFunction: 'register_taxonomy()',
      reservedSlugs: TAXONOMY_SPEC.reservedSlugs,
      slugMaxLength: 32,
      termArgs: ['default_term'],
      title: 'Taxonomies',
    })
  })

  it('meta', () => {
    expect(plain(META_SPEC)).toEqual({
      arrayArgs: {},
      checkArgs: '[fn]',
      cliName: 'meta',
      codeArgs: [],
      dir: 'meta',
      dirKind: 'meta',
      endpoint: 'loopress/v1/post-meta',
      noun: 'post meta',
      plural: 'post meta',
      registeredEndpoint: 'loopress/v1/registered-post-meta',
      registerFunction: 'register_post_meta()',
      reservedSlugs: [],
      slugMaxLength: 20,
      termArgs: [],
      title: 'Post meta',
    })
  })

  it('role', () => {
    expect(plain(ROLE_SPEC)).toEqual({
      arrayArgs: {capabilities: [], grant: []},
      checkArgs: '[fn]',
      cliName: 'role',
      codeArgs: [],
      dir: 'roles',
      dirKind: 'role',
      endpoint: 'loopress/v1/roles',
      keys: {known: ['capabilities', 'grant', 'name'], refuse: true},
      noun: 'role',
      plural: 'roles',
      registeredEndpoint: 'loopress/v1/registered-roles',
      registerFunction: 'add_role()',
      reservedSlugs: [],
      slugMaxLength: 50,
      termArgs: [],
      title: 'Roles',
    })
  })

  it('pattern', () => {
    expect(plain(PATTERN_SPEC)).toEqual({
      arrayArgs: {blockTypes: [], categories: [], keywords: [], postTypes: [], templateTypes: []},
      checkArgs: '[fn]',
      cliName: 'pattern',
      codeArgs: ['filePath'],
      dir: 'patterns',
      dirKind: 'pattern',
      endpoint: 'loopress/v1/patterns',
      file: {extension: '.html', format: '[fn]', parse: '[fn]'},
      noun: 'pattern',
      plural: 'patterns',
      registeredEndpoint: 'loopress/v1/registered-patterns',
      registerFunction: 'register_block_pattern()',
      reservedSlugs: [],
      slugMaxLength: 100,
      termArgs: [],
      title: 'Patterns',
    })
  })
})

describe('file helpers', () => {
  it('extensions, endpoints and file formats', () => {
    expect(fileExtension(CPT_SPEC)).toBe('.json')
    expect(fileExtension(PATTERN_SPEC)).toBe('.html')
    expect(itemEndpoint(CPT_SPEC, 'a b/c')).toBe('loopress/v1/post-types/a%20b%2Fc')
    expect(formatDeclaredFile(CPT_SPEC, {a: 1})).toBe('{\n  "a": 1\n}\n')
    expect(parseDeclaredFile(CPT_SPEC, '/x/book.json', '{"a":1}')).toEqual({args: {a: 1}, slug: 'book'})
    expect(parseDeclaredFile(PATTERN_SPEC, '/x/hero.html', '<!--\ntitle: Hi\n-->\n<p>x</p>')).toEqual({
      args: {content: '<p>x</p>', title: 'Hi'},
      slug: 'hero',
    })
    expect(parseDeclaredArgs('{"a":[1]}')).toEqual({a: [1]})
    expect(() => parseDeclaredArgs('[1]')).toThrow('not a JSON object of arguments')
    expect(() => parseDeclaredArgs('"x"')).toThrow('not a JSON object of arguments')
  })

  it('reads and writes pattern headers', () => {
    const args = parsePatternFile(
      'my-hero',
      '<!--\nblock-types: core/a, core/b\ncategories: x,,y\ndescription: A desc\ninserter: false\nkeywords: k\npost-types: post\ntemplate-types: 404\nviewport-width: 800\n-->\n<p>b</p>',
    )
    expect(args).toEqual({
      blockTypes: ['core/a', 'core/b'],
      categories: ['x', 'y'],
      content: '<p>b</p>',
      description: 'A desc',
      inserter: false,
      keywords: ['k'],
      postTypes: ['post'],
      templateTypes: ['404'],
      title: 'My hero',
      viewportWidth: 800,
    })
    expect(parsePatternFile('a', '<!--\ninserter: true\n-->\n').inserter).toBe(true)
    expect(() => parsePatternFile('a', '<!--\ninserter: yes\n-->\n')).toThrow('"inserter" must be "true" or "false", got "yes"')
    expect(() => parsePatternFile('a', '<!--\nviewport-width: 8x\n-->\n')).toThrow('"viewport-width" must be a whole number, got "8x"')
    expect(() => parsePatternFile('a', '<!--\nviewport-width: -8\n-->\n')).toThrow('must be a whole number')
    expect(formatPatternFile(args)).toBe(
      '<!--\nblock-types: core/a, core/b\ncategories: x, y\ndescription: A desc\ninserter: false\nkeywords: k\npost-types: post\ntemplate-types: 404\ntitle: My hero\nviewport-width: 800\n-->\n<p>b</p>',
    )
    expect(formatPatternFile({title: 'T'})).toBe('<!--\ntitle: T\n-->\n')
  })
})

describe('declaredFileChecker messages', () => {
  const check = (spec: DeclaredTypeSpec, file: string, raw: string) => { declaredFileChecker(spec)(raw, file); }

  it('slugs', () => {
    expect(() => { check(CPT_SPEC, 'Bad.json', '{}'); }).toThrow(
      '"Bad" is not a valid post type slug: 1 to 20 lowercase letters, digits, "_" or "-"',
    )
    expect(() => { check(CPT_SPEC, `${'a'.repeat(21)}.json`, '{}'); }).toThrow('not a valid post type slug')
    expect(() => { check(CPT_SPEC, `${'a'.repeat(20)}.json`, '{}'); }).not.toThrow()
    expect(() => { check(CPT_SPEC, 'a_b-1.json', '{}'); }).not.toThrow()
    expect(() => { check(CPT_SPEC, '.json', '{}'); }).toThrow('not a valid post type slug')
    expect(() => { check(CPT_SPEC, 'a.b.json', '{}'); }).toThrow('not a valid post type slug')
  })

  it('reserved slugs', () => {
    expect(() => { check(CPT_SPEC, 'page.json', '{}'); }).toThrow('the post type slug "page" is reserved by WordPress: rename the file')
    expect(() => { check(CPT_SPEC, 'wp_book.json', '{}'); }).toThrow('reserved by WordPress')
    expect(() => { check(CPT_SPEC, 'year.json', '{}'); }).not.toThrow()
    expect(() => { check(TAXONOMY_SPEC, 'category.json', '{}'); }).toThrow('the taxonomy slug "category" is reserved by WordPress')
    expect(() => { check(ROLE_SPEC, 'wp_x.json', '{"name":"X"}'); }).toThrow('reserved by WordPress')
    expect(() => { check(ROLE_SPEC, 'editor.json', '{"grant":["x"]}'); }).not.toThrow()
    expect(() => { check(META_SPEC, 'page.json', '{}'); }).not.toThrow()
  })

  it.each([
    ['PostTypeService', CPT_SPEC],
    ['TaxonomyService', TAXONOMY_SPEC],
  ])('has the reserved slugs of the plugin\'s %s', (service, spec) => {
    // Not a relative path: Stryker runs a copy of cli/ from cli/.stryker-tmp/.
    // The last `/cli/`: the checkout itself may sit in a directory of that name.
    const repo = import.meta.url.slice(0, import.meta.url.lastIndexOf('/cli/'))
    const php = readFileSync(new URL(`${repo}/wordpress-plugin/src/PostTypes/Service/${service}.php`), 'utf8')
    const list = /function reservedSlugs\(\): array\s*\{\s*return \[([^\]]*)\]/u.exec(php)?.[1] ?? ''
    expect(spec.reservedSlugs).toEqual(list.matchAll(/'([^']+)'/gu).map(([, slug]) => slug).toArray())
  })

  it('array arguments', () => {
    expect(() => { check(CPT_SPEC, 'a.json', '{"labels":"x"}'); }).toThrow('"labels" must be a JSON object or array')
    expect(() => { check(CPT_SPEC, 'a.json', '{"labels":null}'); }).toThrow('"labels" must be a JSON object or array')
    expect(() => { check(CPT_SPEC, 'a.json', '{"rewrite":"x"}'); }).toThrow('"rewrite" must be a JSON object or array (or true, false)')
    expect(() => { check(CPT_SPEC, 'a.json', '{"rewrite":true,"supports":false,"labels":{}}'); }).not.toThrow()
    expect(() => { check(CPT_SPEC, 'a.json', '{"supports":true}'); }).toThrow('(or false)')
  })

  it('terms and code', () => {
    expect(() => { check(TAXONOMY_SPEC, 'a.json', '{"default_term":"x"}'); }).toThrow(
      '"default_term" creates a term, and Loopress doesn\'t sync terms: remove it and create the term in wp-admin',
    )
    expect(() => { check(CPT_SPEC, 'a.json', '{"rest_controller_class":"X"}'); }).toThrow(
      '"rest_controller_class" runs PHP code, use a hook instead of a file for it',
    )
    expect(() => { check(PATTERN_SPEC, 'a.html', '<!--\ntitle: T\n-->\n'); }).not.toThrow()
  })

  it('roles and patterns', () => {
    expect(() => { check(ROLE_SPEC, 'a.json', '{}'); }).toThrow('"name" must be a non-empty string')
    expect(() => { check(ROLE_SPEC, 'a.json', '{"name":"  "}'); }).toThrow('"name" must be a non-empty string')
    expect(() => { check(ROLE_SPEC, 'a.json', '{"name":"A","capabilities":{"x":1}}'); }).toThrow(
      '"capabilities" must map each capability name to true or false',
    )
    expect(() => { check(ROLE_SPEC, 'a.json', '{"name":"A","capabilities":{"x":true}}'); }).not.toThrow()
    expect(() => { check(ROLE_SPEC, 'a.json', '{"name":"A"}'); }).not.toThrow()
    expect(() => { check(ROLE_SPEC, 'editor.json', '{"grant":["edit_places"]}'); }).not.toThrow()
    expect(() => { check(ROLE_SPEC, 'editor.json', '{"grant":[]}'); }).not.toThrow()
    expect(() => { check(ROLE_SPEC, 'editor.json', '{"name":"E","grant":["x"]}'); }).toThrow('"name" is not allowed on a built-in role')
    expect(() => { check(ROLE_SPEC, 'editor.json', '{}'); }).toThrow('"grant" must be a list of capability names')
    expect(() => { check(ROLE_SPEC, 'a.json', '{"name":"A","grant":["x"]}'); }).toThrow('"grant" only works on a built-in role')
    expect(() => parsePatternFile('a', '<!--\ndescription: d\n-->\n')).not.toThrow()
    expect(() => PATTERN_SPEC.checkArgs?.({title: ' '}, 'a')).toThrow('"title" must be a non-empty string')
    expect(() => PATTERN_SPEC.checkArgs?.({}, 'a')).toThrow('"title" must be a non-empty string')
  })

  it('post meta', () => {
    const meta = (value: unknown) => { check(META_SPEC, 'post.json', JSON.stringify(value)); }
    const ok = {type: 'string'}
    expect(() => { meta({k: ok}); }).not.toThrow()
    expect(() => { meta({'bad key': ok}); }).toThrow('"bad key" is not a valid meta key: 1 to 255 letters, digits, "_" or "-"')
    expect(() => { meta({['a'.repeat(256)]: ok}); }).toThrow('is not a valid meta key')
    expect(() => { meta({['a'.repeat(255)]: ok}); }).not.toThrow()
    expect(() => { meta({'a-_1': ok}); }).not.toThrow()
    expect(() => { meta({k: 'x'}); }).toThrow('"k" must be a JSON object of register_post_meta() arguments')
    expect(() => { meta({k: {...ok, sanitize_callback: 'x'}}); }).toThrow('"k": "sanitize_callback" runs PHP code, use a hook instead of a file for it')
    expect(() => { meta({k: {...ok, auth_callback: 'x'}}); }).toThrow('"k": "auth_callback" runs PHP code')
    expect(() => { meta({k: {}}); }).toThrow('"k": "type" must be one of array, boolean, integer, number, object, string')
    expect(() => { meta({k: {type: 'nope'}}); }).toThrow('must be one of array, boolean, integer, number, object, string')
    expect(() => { meta({k: {type: 'toString'}}); }).toThrow('"type" must be one of')
    expect(() => { meta({k: {...ok, single: 'x'}}); }).toThrow('"k": "single" must be true or false')
    expect(() => { meta({k: {...ok, single: true}}); }).not.toThrow()
    expect(() => { meta({k: {...ok, show_in_rest: 'x'}}); }).toThrow('"k": "show_in_rest" must be true, false or an object')
    expect(() => { meta({k: {...ok, show_in_rest: true}}); }).not.toThrow()
    expect(() => { meta({k: {...ok, show_in_rest: {prepare_callback: 'x'}}}); }).toThrow(
      '"k": "show_in_rest.prepare_callback" runs PHP code, use a hook instead of a file for it',
    )
    expect(() => { meta({k: {type: 'array', show_in_rest: true}}); }).toThrow(
      '"k": a array exposed in REST needs "show_in_rest": { "schema": {...} }',
    )
    expect(() => { meta({k: {type: 'object', show_in_rest: {}}}); }).toThrow('a object exposed in REST needs')
    expect(() => { meta({k: {type: 'object', show_in_rest: {schema: 'x'}}}); }).toThrow('exposed in REST needs')
    expect(() => { meta({k: {type: 'array', show_in_rest: {schema: {}}}}); }).not.toThrow()
    expect(() => { meta({k: {type: 'array'}}); }).not.toThrow()
    expect(() => { meta({k: {type: 'array', show_in_rest: false}}); }).not.toThrow()
    expect(() => { meta({k: {type: 'integer', default: 1.5}}); }).toThrow('"k": "default" must be a integer')
    expect(() => { meta({k: {type: 'integer', default: 2}}); }).not.toThrow()
    expect(() => { meta({k: {type: 'boolean', default: 'x'}}); }).toThrow('"default" must be a boolean')
    expect(() => { meta({k: {type: 'number', default: 'x'}}); }).toThrow('"default" must be a number')
    expect(() => { meta({k: {type: 'string', default: 1}}); }).toThrow('"default" must be a string')
    expect(() => { meta({k: {type: 'array', default: {}, show_in_rest: {schema: {}}}}); }).toThrow('"default" must be a array')
    expect(() => { meta({k: {type: 'object', default: [], show_in_rest: {schema: {}}}}); }).toThrow('"default" must be a object')
    expect(() => { meta({k: {type: 'object', default: {}, show_in_rest: {schema: {}}}}); }).not.toThrow()
  })
})
