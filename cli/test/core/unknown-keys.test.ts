import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {CPT_SPEC, formatDeclaredFile, parseDeclaredFile, ROLE_SPEC, TAXONOMY_SPEC} from '../../src/core/declared-type-format.js'
import {validateLocal} from '../../src/core/validate-local.js'
import {declaredTypeMaterializer} from '../../src/resources/declared-type/rollback.js'
import {parseLocalOption, toLocalOption} from '../../src/resources/option/format.js'

let cwd: string

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'lps-unknown-keys-'))
})

afterEach(() => {
  rmSync(cwd, {force: true, recursive: true})
})

function write(dir: string, name: string, content: string): string {
  mkdirSync(join(cwd, dir), {recursive: true})
  writeFileSync(join(cwd, dir, name), content)
  return join(cwd, dir, name)
}

const json = (data: unknown): string => JSON.stringify(data)

describe('unknown keys', () => {
  it('passes the files today\'s pull writes without a word', async () => {
    const option = toLocalOption({autoload: 'on', name: 'blogname', revision: 'r1', value: 'Acme'}, false, {'.': 'page'})
    write('options', 'blogname.json', json(option))
    write('roles', 'shop.json', formatDeclaredFile(ROLE_SPEC, {capabilities: {read: true}, name: 'Shop'}))
    write('roles', 'editor.json', formatDeclaredFile(ROLE_SPEC, {grant: ['edit_books']}))
    write('cpt', 'book.json', formatDeclaredFile(CPT_SPEC, {label: 'Books', public: true, supports: ['title']}))
    write('taxonomies', 'genre.json', formatDeclaredFile(TAXONOMY_SPEC, {label: 'Genres', object_type: ['book']}))
    write('forms', '1-contact.json', json({fields: {}, id: '1', meta: {}, settings: {form_title: 'Contact'}}))

    expect(await validateLocal(cwd)).toMatchObject({problems: [], warnings: []})
  })

  it('accepts $schema and the revision an older pull wrote', async () => {
    const older = {$schema: 'x', revision: 'r1'}
    write('options', 'blogname.json', json({...older, autoload: 'on', name: 'blogname', value: 'Acme'}))
    write('roles', 'shop.json', json({...older, name: 'Shop'}))
    write('cpt', 'book.json', json({...older, label: 'Books'}))

    expect(await validateLocal(cwd)).toMatchObject({problems: [], warnings: []})
  })

  it('refuses a misspelled option or role key, naming the right one', async () => {
    const option = write('options', 'blogname.json', json({autoload: 'on', name: 'blogname', readonyl: true, value: 'Acme'}))
    const role = write('roles', 't.json', json({capabilites: {read: true}, name: 'T'}))

    const {problems} = await validateLocal(cwd)

    expect(problems).toContainEqual({file: option, message: 'unknown key(s) "readonyl" (did you mean "readonly"?)'})
    expect(problems).toContainEqual({file: role, message: 'unknown key(s) "capabilites" (did you mean "capabilities"?)'})
    expect(problems).toHaveLength(2)
    // What `option push` and `role push` read the files with, so they leave them out too.
    expect(() => parseLocalOption(json({autoload: 'on', name: 'a', readonyl: true, value: 1}))).toThrow('did you mean "readonly"?')
    expect(() => parseDeclaredFile(ROLE_SPEC, role, json({capabilites: {}, name: 'T'}))).toThrow('did you mean "capabilities"?')
  })

  it('only warns about a post type, taxonomy or form key', async () => {
    const cpt = write('cpt', 'book.json', json({pubic: true, show_in_graphql: true}))
    const taxonomy = write('taxonomies', 'genre.json', json({hierarchial: true}))
    const form = write('forms', '1-contact.json', json({feilds: {}, id: '1', settings: {}}))

    const {valid, warnings} = await validateLocal(cwd)

    expect(valid).toBe(true)
    expect(warnings).toEqual(
      expect.arrayContaining([
        {file: cpt, message: 'unknown argument(s) "pubic" (did you mean "public"?), "show_in_graphql" of register_post_type(), pushed as is in case a plugin reads them'},
        {file: taxonomy, message: 'unknown argument(s) "hierarchial" (did you mean "hierarchical"?) of register_taxonomy(), pushed as is in case a plugin reads them'},
        {file: form, message: 'unknown key(s) "feilds" (did you mean "fields"?)'},
      ]),
    )
    expect(warnings).toHaveLength(3)
  })

  it('restores a role snapshot holding a key that is now refused', async () => {
    const roles = join(cwd, 'roles')
    mkdirSync(roles)
    await declaredTypeMaterializer(ROLE_SPEC)('t', {capabilites: {}, name: 'T'}, roles)

    expect((await validateLocal(cwd)).problems).toEqual([])
    const restored = readFileSync(join(roles, 't.json'), 'utf8')
    expect(JSON.parse(restored)).toEqual({name: 'T'})
  })
})
