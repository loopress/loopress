import {describe, expect, it} from 'vitest'

import {parseLocalOption, toLocalOption, withoutSiteOnlyKeys} from '../../../src/resources/option/format.js'
import {optionStateProvider} from '../../../src/resources/option/state.js'

// `custom_css_post_id` of another site can be a page here (see OptionsService in the plugin).
describe('keys of theme_mods that stay on their site', () => {
  const value = {color: 'red', custom_css_post_id: 47}

  it.each([47, -1])('leaves the id %i out of a file read by push and diff', (id) => {
    const raw = JSON.stringify({autoload: 'yes', name: 'theme_mods_astra', value: {...value, custom_css_post_id: id}})

    expect(parseLocalOption(raw).value).toEqual({color: 'red'})
  })

  it('leaves it out of what a pull writes, from an older plugin too', () => {
    const pulled = toLocalOption({autoload: 'yes', name: 'theme_mods_astra', revision: 'r', value}, undefined, undefined)

    expect(pulled.value).toEqual({color: 'red'})
  })

  it('reads a value holding nothing else as the empty array WordPress answers', () => {
    expect(withoutSiteOnlyKeys('theme_mods_astra', {custom_css_post_id: -1})).toEqual([])
  })

  it('reads keys left as 0 to n-1 as the array PHP answers', () => {
    expect(withoutSiteOnlyKeys('theme_mods_astra', {0: false, custom_css_post_id: -1})).toEqual([false])
    expect(withoutSiteOnlyKeys('theme_mods_astra', {1: false, custom_css_post_id: -1})).toEqual({1: false})
  })

  it('reads them the same way when the id was never there', () => {
    expect(withoutSiteOnlyKeys('theme_mods_astra', {1: 'b', 0: 'a'})).toEqual(['a', 'b'])
  })

  it.each(['my_plugin_settings', 'theme_modſ_settings'])('leaves a key of the same name in %s', (name) => {
    expect(withoutSiteOnlyKeys(name, value)).toEqual(value)
  })

  it('matches the prefix whatever its ASCII case, like the plugin', () => {
    expect(withoutSiteOnlyKeys('Theme_Mods_astra', value)).toEqual({color: 'red'})
  })

  it('drops it from a state saved by an older version, so it is no outside edit', () => {
    const baseline = new Map([['theme_mods_astra', {autoload: 'yes', value}]])

    expect(optionStateProvider.matchBaseline?.(baseline, new Map())).toEqual(new Map([['theme_mods_astra', {autoload: 'yes', value: {color: 'red'}}]]))
  })
})
