import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {optionStateProvider} from '../../../src/resources/option/state.js'

describe('optionStateProvider.remote', () => {
  let dir: string
  const get = vi.fn(async (path: string) => ({autoload: 'on', value: `site ${path.split('/').at(-1)}`}))
  const wp = {get} as unknown as WpClient

  beforeEach(() => {
    get.mockClear()
    dir = mkdtempSync(join(tmpdir(), 'lps-option-state-'))
    writeFileSync(join(dir, 'tracked.json'), JSON.stringify({autoload: 'on', name: 'tracked', readonly: false, value: 'local'}))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('reads only the options tracked in the directory', async () => {
    const state = await optionStateProvider.remote(wp, () => {}, dir)

    expect(state).toEqual(new Map([['tracked', {autoload: 'on', value: 'site tracked'}]]))
  })

  it('also reads the named items no local file tracks, each one once', async () => {
    const state = await optionStateProvider.remote(wp, () => {}, dir, ['tracked', 'untracked'])

    expect(state.get('untracked')).toEqual({autoload: 'on', value: 'site untracked'})
    expect(get).toHaveBeenCalledTimes(2)
  })
})
