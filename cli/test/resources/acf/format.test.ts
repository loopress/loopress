import {describe, expect, it} from 'vitest'

import {acfEndpoint, acfFieldChanges, acfObjectEndpoint, getAcfKey, isSameAcf, keepAcfFileForm, withDefaultBindings} from '../../../src/resources/acf/format.js'

describe('acf-format', () => {
  describe('keepAcfFileForm', () => {
    // What ACF fills in on a field the file wrote short.
    const full = (field: Record<string, unknown>) => ({required: 0, instructions: '', ...field})
    const a = {key: 'field_a', label: 'A'}
    const b = {key: 'field_b', label: 'B'}
    const keep = (file: Array<Record<string, unknown>>, site: unknown[]) => {
      const stored = file.map((field) => full(field))
      return keepAcfFileForm({fields: file}, {fields: stored, menu_order: 0}, {fields: site, menu_order: 0})
    }

    it('leaves the defaults out of the parts the file wrote', () => {
      expect(keep([a, b], [full({...a, label: 'New'}), full(b)])).toEqual({fields: [{...a, label: 'New'}, b]})
    })

    it('writes an added field in full without touching the others', () => {
      const added = full({key: 'field_c', label: 'C'})

      expect(keep([a, b], [added, full(a), full(b)])).toEqual({fields: [added, a, b]})
    })

    it('drops a removed field and follows a moved one by its key', () => {
      expect(keep([a, b], [full(b)])).toEqual({fields: [b]})
      expect(keep([a, b], [full(b), full(a)])).toEqual({fields: [b, a]})
    })

    it('writes a default changed on the site', () => {
      expect(keep([a], [full({...a, required: 1})])).toEqual({fields: [{...a, required: 1}]})
    })

    it('goes down into sub fields and keyed flexible content layouts', () => {
      const group = (child: Record<string, unknown>) => ({
        fields: [{key: 'field_r', sub_fields: [child]}, {key: 'field_f', layouts: {layout_x: {key: 'layout_x', sub_fields: [child]}}}],
      })

      const renamed = {...a, label: 'New'}
      const stored = full(a)
      const onSite = full(renamed)

      expect(keepAcfFileForm(group(a), group(stored), group(onSite))).toEqual(group(renamed))
    })
  })

  describe('keepAcfFileForm, ordered maps', () => {
    // The comparison reads a list of layouts as a map named "0", "1"..., which must not reach the file.
    it('keeps layouts written as a list', () => {
      const group = (...labels: string[]) => ({
        fields: [{key: 'field_f', layouts: labels.map((label, index) => ({key: `layout_${index}`, label})), type: 'flexible_content'}],
      })
      const keep = (file: unknown, site: unknown) => keepAcfFileForm(file, withDefaultBindings(file), withDefaultBindings(site))

      expect(keep(group('One', 'Two'), group('One', 'New'))).toEqual(group('One', 'New'))
      expect(keep(group('One'), group('One', 'Two'))).toEqual(group('One', 'Two'))
      expect(keep(group('One', 'Two'), group('One'))).toEqual(group('One'))
    })

    it('matches layouts written as a list by key when one before the end is removed or moved', () => {
      const layout = (name: string) => ({key: `layout_${name}`, sub_fields: [{key: `field_${name}`, type: 'text'}]})
      const group = (...names: string[]) => ({fields: [{key: 'field_f', layouts: names.map((name) => layout(name)), type: 'flexible_content'}]})
      const file = group('a', 'b')
      // The site's copy holds the defaults the file leaves out.
      const keep = (site: unknown) => keepAcfFileForm(file, withDefaultBindings(file), withDefaultBindings(site))

      expect(keep(group('b'))).toEqual(group('b'))
      expect(keep(group('b', 'a'))).toEqual(group('b', 'a'))
    })

    it('writes choices as a map when the site no longer numbers them from 0', () => {
      const kept = keepAcfFileForm({choices: ['one', 'two']}, {choices: ['one', 'two']}, {choices: {0: 'one', 2: 'three'}})

      expect(kept).toEqual({choices: {0: 'one', 2: 'three'}})
    })

    it('keeps the site order of choices, option groups and layouts', () => {
      const file = {choices: {b: 'B', c: 'C'}, groups: {choices: {G: {y: 'Y', z: 'Z'}}}, layouts: {two: {label: 'Two'}}}
      const site = {choices: {a: 'A', b: 'B', c: 'C'}, groups: {choices: {G: {z: 'Z', y: 'Y'}}}, layouts: {one: {label: 'One'}, two: {label: 'Two'}}}

      const kept = keepAcfFileForm(file, file, site) as typeof site

      expect(Object.keys(kept.choices)).toEqual(['a', 'b', 'c'])
      expect(Object.keys(kept.groups.choices.G)).toEqual(['z', 'y'])
      expect(Object.keys(kept.layouts)).toEqual(['one', 'two'])
    })
  })

  describe('isSameAcf', () => {
    it('tells a choices map from a list of the same pairs', () => {
      expect(isSameAcf({choices: {a: 'A'}}, {choices: [['a', 'A']]})).toBe(false)
    })
  })

  describe('withDefaultBindings', () => {
    it('treats an absent allow_in_bindings as false on fields, sub fields and layouts', () => {
      const group = {fields: [{key: 'field_a', type: 'repeater', sub_fields: [{key: 'field_b', type: 'text'}]}, {allow_in_bindings: true, key: 'field_c', type: 'text'}], key: 'group_x'}

      expect(withDefaultBindings(group)).toEqual({
        fields: [
          {allow_in_bindings: false, key: 'field_a', sub_fields: [{allow_in_bindings: false, key: 'field_b', type: 'text'}], type: 'repeater'},
          {allow_in_bindings: true, key: 'field_c', type: 'text'},
        ],
        key: 'group_x',
      })
    })
  })

  describe('withDefaultBindings keyed layouts', () => {
    it('reaches the sub fields of layouts stored as an object', () => {
      const group = {fields: [{key: 'field_a', layouts: {layout_a: {key: 'layout_a', sub_fields: [{key: 'field_b', type: 'text'}]}}, type: 'flexible_content'}], key: 'group_x'}

      expect(withDefaultBindings(group)).toEqual({
        fields: [{allow_in_bindings: false, key: 'field_a', layouts: {layout_a: {key: 'layout_a', sub_fields: [{allow_in_bindings: false, key: 'field_b', type: 'text'}]}}, type: 'flexible_content'}],
        key: 'group_x',
      })
    })
  })

  describe('acfFieldChanges', () => {
    it('matches top-level fields by key and names them, falling back to the key', () => {
      const before = {fields: [{key: 'f1', name: 'price'}, {key: 'f2', name: 'gone'}, {key: 'f4', name: 'same'}]}
      const after = {fields: [{key: 'f1', name: 'cost'}, {key: 'f3', name: ''}, {key: 'f4', name: 'same'}]}

      expect(acfFieldChanges(before, after)).toEqual({added: ['f3'], changed: ['cost'], removed: ['gone']})
    })

    it('treats a group without a fields array as having none', () => {
      expect(acfFieldChanges({}, {fields: [{key: 'f1', name: 'a'}]})).toEqual({added: ['a'], changed: [], removed: []})
    })
  })

  describe('acfEndpoint', () => {
    it('builds the REST endpoint for each object type', () => {
      expect(acfEndpoint('field-groups')).toBe('loopress/v1/acf/field-groups')
      expect(acfEndpoint('post-types')).toBe('loopress/v1/acf/post-types')
      expect(acfEndpoint('taxonomies')).toBe('loopress/v1/acf/taxonomies')
      expect(acfEndpoint('options-pages')).toBe('loopress/v1/acf/options-pages')
    })
  })

  describe('acfObjectEndpoint', () => {
    it('builds the REST endpoint for a single object by key', () => {
      expect(acfObjectEndpoint('field-groups', 'group_1')).toBe('loopress/v1/acf/field-groups/group_1')
      expect(acfObjectEndpoint('options-pages', 'ui_options_page_1')).toBe('loopress/v1/acf/options-pages/ui_options_page_1')
    })
  })

  describe('getAcfKey', () => {
    it('returns the key when it is a non-empty string', () => {
      expect(getAcfKey({key: 'group_123'})).toBe('group_123')
    })

    it('returns null when key is missing', () => {
      expect(getAcfKey({title: 'No key'})).toBeNull()
    })

    it('returns null when key is an empty string', () => {
      expect(getAcfKey({key: ''})).toBeNull()
    })

    it('returns null when key is only whitespace', () => {
      expect(getAcfKey({key: ' '.repeat(3)})).toBeNull()
    })

    it('returns null when key is not a string', () => {
      expect(getAcfKey({key: 123})).toBeNull()
    })
  })

  describe('acfFieldChanges on malformed groups', () => {
    it('reads a missing group, a group without fields and fields without a key as no fields', () => {
      expect(acfFieldChanges(undefined, {fields: [null, {name: 'no_key'}, {key: 'field_a', name: 'a'}]})).toEqual({
        added: ['a'],
        changed: [],
        removed: [],
      })
      expect(acfFieldChanges({fields: 'nope'}, {})).toEqual({added: [], changed: [], removed: []})
    })

    it('names a field without a name by its key', () => {
      expect(acfFieldChanges({fields: [{key: 'field_a', name: ''}]}, {fields: [{key: 'field_b'}]})).toEqual({
        added: ['field_b'],
        changed: [],
        removed: ['field_a'],
      })
    })
  })
})
