import {describe, expect, it} from 'vitest'

import {FORM_ENDPOINT, formEndpoint, getFormId, getFormTitle, sanitizeForm, stripActiveContent, strippedStrings} from '../../../src/resources/form/format.js'

describe('form-format', () => {
  it('exposes the forms REST endpoint', () => {
    expect(FORM_ENDPOINT).toBe('loopress/v1/forms')
  })

  describe('formEndpoint', () => {
    it('builds the single-form REST endpoint for an id', () => {
      expect(formEndpoint(8)).toBe('loopress/v1/forms/8')
    })
  })

  describe('getFormId', () => {
    it('returns the numeric id when present', () => {
      expect(getFormId({id: 7})).toBe(7)
    })

    it('coerces a numeric string id', () => {
      expect(getFormId({id: '7'})).toBe(7)
    })

    it('returns null when id is missing', () => {
      expect(getFormId({})).toBeNull()
    })

    it('returns null when id is zero', () => {
      expect(getFormId({id: 0})).toBeNull()
    })

    it('returns null when id is negative', () => {
      expect(getFormId({id: -1})).toBeNull()
    })

    it('returns null when id is not an integer', () => {
      expect(getFormId({id: 1.5})).toBeNull()
    })

    it('returns null when id is not numeric at all', () => {
      expect(getFormId({id: 'not-a-number'})).toBeNull()
    })
  })

  describe('getFormTitle', () => {
    it('returns settings.form_title when present', () => {
       
      expect(getFormTitle({settings: {form_title: 'Contact Us'}})).toBe('Contact Us')
    })

    it('returns "(untitled)" when settings is missing', () => {
      expect(getFormTitle({})).toBe('(untitled)')
    })

    it('returns "(untitled)" when form_title is missing', () => {
      expect(getFormTitle({settings: {}})).toBe('(untitled)')
    })

    it('returns "(untitled)" when form_title is blank', () => {
       
      expect(getFormTitle({settings: {form_title: ' '.repeat(3)}})).toBe('(untitled)')
    })

    it('returns "(untitled)" when form_title is not a string', () => {
       
      expect(getFormTitle({settings: {form_title: 42}})).toBe('(untitled)')
    })
  })

  describe('active content', () => {
    const form = {
      fields: {3: {code: '<style>.x{color:red}</style><p>Hi</p>', label: 'Name'}, 4: {label: '<img src=x onerror="alert(1)">'}},
      id: 9,
      settings: {form_title: 'Contact', notifications: {1: {message: '<script>x</script>'}}},
    }

    it('strips what the plugin strips and keeps benign HTML byte for byte', () => {
      expect(stripActiveContent('<p class="a">Hi</p>')).toBe('<p class="a">Hi</p>')
      expect(stripActiveContent('<a href="javascript:alert(1)">x</a>')).toBe('<a href="alert(1)">x</a>')
      expect(stripActiveContent('a<script src=x>')).toBe('a')
    })

    it('lists each string a push would change, with what it loses, notifications only when pushed', () => {
      expect(strippedStrings(form)).toEqual([
        {path: 'fields.3.code', removed: ['<style>.x{color:red}</style>']},
        {path: 'fields.4.label', removed: ['onerror="alert(1)"']},
      ])
      expect(strippedStrings(form, true).map(({path}) => path)).toContain('settings.notifications.1.message')
    })

    it('reads a form as the site would store it', () => {
      expect(sanitizeForm(form)).toEqual({
        fields: {3: {code: '<p>Hi</p>', label: 'Name'}, 4: {label: '<img src=x>'}},
        id: 9,
        settings: {form_title: 'Contact', notifications: {1: {message: '<script>x</script>'}}},
      })
    })
  })
})
