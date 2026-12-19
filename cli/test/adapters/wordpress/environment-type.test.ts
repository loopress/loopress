import {describe, expect, it, vi} from 'vitest'

import {assertLocalTypeMatchesSite, environmentTypeMismatch} from '../../../src/adapters/wordpress/environment-type.js'
import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'

function site(response: unknown) {
  const get = vi.fn().mockImplementation(async () => {
    if (response instanceof Error) throw response
    return response
  })
  return {get} as unknown as WpClient
}

describe('environmentTypeMismatch', () => {
  it('is undefined when the site says what was chosen, development counting as local', () => {
    expect(environmentTypeMismatch('a', 'local', 'local')).toBeUndefined()
    expect(environmentTypeMismatch('a', 'local', 'development')).toBeUndefined()
    expect(environmentTypeMismatch('a', 'production', 'production')).toBeUndefined()
  })

  it('names both types and the fix on a mismatch', () => {
    const message = environmentTypeMismatch('a', 'local', 'production')
    expect(message).toMatch(/type "local", but the site says "production"/u)
    expect(message).toMatch(/WP_ENVIRONMENT_TYPE/u)
    expect(message).toMatch(/ddev config/u)
  })
})

describe('assertLocalTypeMatchesSite', () => {
  it('refuses a local environment on a site that says production', async () => {
    const production = site({environmentType: 'production', resources: []})
    await expect(assertLocalTypeMatchesSite(production, {name: 'x', type: 'local'})).rejects.toThrow(/site says "production"/u)
  })

  it('lets through a match, a non-local environment, and a site that cannot be asked', async () => {
    await expect(assertLocalTypeMatchesSite(site({environmentType: 'local', resources: []}), {name: 'x', type: 'local'})).resolves.toBeUndefined()
    await expect(assertLocalTypeMatchesSite(site({environmentType: 'local', resources: []}), {name: 'x', type: 'production'})).resolves.toBeUndefined()
    const offline = site(new Error('offline'))
    await expect(assertLocalTypeMatchesSite(offline, {name: 'x', type: 'local'})).resolves.toBeUndefined()
  })
})
