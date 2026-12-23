import {mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import type {WpClient} from '../../../src/adapters/wordpress/wp-client.js'

import {menuStateProvider} from '../../../src/resources/menu/state.js'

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
})
