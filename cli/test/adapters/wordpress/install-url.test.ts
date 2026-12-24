import {describe, expect, it} from 'vitest'

import {installUrl} from '../../../src/adapters/wordpress/install-url.js'

describe('installUrl', () => {
  it.each([
    ['WordPress in its own directory', {url: 'https://example.com/wp'}, 'https://example.com/wp'],
    ['a trailing slash', {url: 'https://example.com/wp/'}, 'https://example.com/wp'],
    ['WordPress at the site address', {url: 'https://example.com'}, 'https://example.com'],
  ])('reads it from the index: %s', (_name, index, expected) => {
    expect(installUrl(index, 'https://example.com')).toBe(expected)
  })

  it.each([
    ['no index', undefined],
    ['no url', {}],
    ['a url that does not parse', {url: 'wp'}],
    ['another host', {url: 'https://evil.example/wp'}],
    ['another port', {url: 'https://example.com:8443/wp'}],
  ])('keeps the site address: %s', (_name, index) => {
    expect(installUrl(index, 'https://example.com')).toBe('https://example.com')
  })
})
