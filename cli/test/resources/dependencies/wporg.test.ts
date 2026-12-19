import got from 'got'
import {describe, expect, it, vi} from 'vitest'

import {fetchPluginInfo, requestPluginInfo, WPORG_INFO} from '../../../src/resources/dependencies/wporg.js'

vi.mock('got', () => ({default: vi.fn()}))

const answer = (body: unknown) => vi.mocked(got).mockReturnValue({json: async () => body} as never)
const fail = (error: unknown) =>
  vi.mocked(got).mockReturnValue({
    async json() {
       
      throw error
    },
  } as never)

describe('requestPluginInfo', () => {
  it('asks the plugin information endpoint for one slug', async () => {
    answer({name: 'Akismet'})
    expect(await requestPluginInfo('akismet')).toEqual({name: 'Akismet'})
    expect(got).toHaveBeenCalledWith(WPORG_INFO, {searchParams: {action: 'plugin_information', 'request[slug]': 'akismet'}, timeout: {request: 10_000}})
    expect(WPORG_INFO).toBe('https://api.wordpress.org/plugins/info/1.2/')
  })

  it('asks for the released versions on request', async () => {
    answer({versions: {}})
    await requestPluginInfo('akismet', {versions: true})
    expect(got).toHaveBeenLastCalledWith(WPORG_INFO, {
      searchParams: {action: 'plugin_information', 'request[fields][versions]': '1', 'request[slug]': 'akismet'},
      timeout: {request: 10_000},
    })
  })

  it('tells a closed plugin from an unlisted one', async () => {
    answer({error: 'closed'})
    expect(await requestPluginInfo('gone')).toEqual({error: 'closed'})
    answer({error: 'Plugin not found.'})
    expect(await requestPluginInfo('nope')).toBeNull()
    answer('text')
    expect(await requestPluginInfo('odd')).toBeNull()
  })

  it('treats a 404 as unlisted and rethrows anything else', async () => {
    fail({response: {statusCode: 404}})
    expect(await requestPluginInfo('x')).toBeNull()
    fail({response: {statusCode: 500}})
    await expect(requestPluginInfo('x')).rejects.toEqual({response: {statusCode: 500}})
    fail({response: 'nope'})
    await expect(requestPluginInfo('x')).rejects.toEqual({response: 'nope'})
    fail({response: null})
    await expect(requestPluginInfo('x')).rejects.toEqual({response: null})
    fail({statusCode: 404})
    await expect(requestPluginInfo('x')).rejects.toEqual({statusCode: 404})
    fail('plain')
    await expect(requestPluginInfo('x')).rejects.toBe('plain')
    fail(null)
    await expect(requestPluginInfo('x')).rejects.toBeNull()
  })
})

describe('fetchPluginInfo', () => {
  it('answers null when the API cannot be reached', async () => {
    fail(new Error('offline'))
    expect(await fetchPluginInfo('x')).toBeNull()
    answer({name: 'X'})
    expect(await fetchPluginInfo('x')).toEqual({name: 'X'})
  })
})
