import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import type {WpClient} from '../../../src/adapters/wordpress/wp-client.js'

import {outsideEdits} from '../../../src/core/push-plan.js'
import {menuStateProvider} from '../../../src/resources/menu/state.js'

type Locations = Record<string, null | string>

const item = (overrides: Record<string, unknown>) => ({
  children: [],
  classes: [],
  description: '',
  target: '',
  title: 'Docs',
  type: 'custom',
  url: 'https://docs.example.com',
  xfn: '',
  ...overrides,
})

describe('menuStateProvider', () => {
  it('reads a custom item as the site stores it: no object and no objectSlug, at any depth', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-menu-state-'))
    const nested = item({children: [item({object: 'custom', title: 'Child'})], object: 'custom'})
    delete (nested as Record<string, unknown>).objectSlug
    writeFileSync(join(dir, 'main.json'), JSON.stringify({items: [nested], name: 'Main', slug: 'main'}))
    const site = {items: [item({children: [item({object: null, objectSlug: null, title: 'Child'})], object: null, objectSlug: null})], name: 'Main', slug: 'main'}
    const wp = {get: async (endpoint: string) => (endpoint.includes('locations') ? {} : [site])} as unknown as WpClient

    const local = await menuStateProvider.local(dir, () => {}, wp)
    const remote = await menuStateProvider.remote(wp, () => {}, dir)

    expect(local.get('menu/main')).toEqual(remote.get('menu/main'))
  })

  it('keeps the target of a post_type item as the file says', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lps-menu-state-'))
    writeFileSync(join(dir, 'main.json'), JSON.stringify({items: [item({object: 'page', objectSlug: 'about', type: 'post_type'})], name: 'Main', slug: 'main'}))

    const local = await menuStateProvider.local(dir, () => {}, {} as WpClient)

    expect(local.get('menu/main')).toMatchObject({items: [{object: 'page', objectSlug: 'about'}]})
  })

  describe('the menu locations of the outside-edit check', () => {
    const edits = (file: Locations, site?: Locations, seen?: Locations) => {
      const state = (value?: Locations) => new Map<string, unknown>(value ? [['menu-locations', value]] : [])
      const remote = state(site)
      return outsideEdits(state(file), remote, menuStateProvider.matchBaseline?.(state(seen), remote) ?? new Map<string, unknown>())
    }

    it('a location a hook or a theme registered since is no edit, while it holds no menu', () => {
      expect(edits({footer: 'main'}, {footer: null})).toEqual([])
      expect(edits({footer: 'main', primary: 'main'}, {footer: null, primary: 'main'}, {primary: 'main'})).toEqual([])
      expect(edits({header: 'main'}, {header: null}, {primary: 'main'})).toEqual([])
    })

    it('a theme that registers no location deleted nothing', () => {
      expect(edits({primary: 'main'}, undefined, {primary: 'main'})).toEqual([])
    })

    it('a menu assigned, replaced or taken off on the site is one', () => {
      expect(edits({footer: 'main'}, {footer: 'other'})).toEqual(['menu-locations'])
      expect(edits({primary: 'main'}, {primary: 'other'}, {primary: 'main'})).toEqual(['menu-locations'])
      expect(edits({primary: 'main'}, {primary: null}, {primary: 'main'})).toEqual(['menu-locations'])
    })
  })
})
