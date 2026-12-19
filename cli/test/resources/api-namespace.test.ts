import {describe, expect, it} from 'vitest'

import {apiNamespaceProblem, DEFAULT_API_NAMESPACE, localApiNamespace} from '../../src/resources/api-namespace.js'

describe('apiNamespaceProblem', () => {
  it.each(['loopress-api/v1', 'my-api/v2', 'a/v10'])('accepts %s', (value) => {
    expect(apiNamespaceProblem(value)).toBeUndefined()
  })

  it.each(['loopress/v1', 'Loopress-api/v1', 'api', 'api/v', '/v1', 'api/v1/', '1api/v1', 42, undefined])('refuses %s', (value) => {
    expect(apiNamespaceProblem(value)).toEqual(expect.any(String))
  })

  it('falls back to the default namespace', () => {
    expect(localApiNamespace({})).toBe(DEFAULT_API_NAMESPACE)
    expect(localApiNamespace({api: {namespace: 'my-api/v2'}})).toBe('my-api/v2')
  })
})

describe('apiNamespaceProblem, reserved namespace', () => {
  it("refuses Loopress's own namespace", () => {
    expect(apiNamespaceProblem('loopress/v1')).toBe(`"api.namespace" cannot be "loopress/v1": it is reserved for Loopress's own endpoints`)
  })
})

describe('apiNamespaceProblem, not a string', () => {
  it.each([[42], [null], [['loopress-api/v1']]])('refuses %j with the type message', (value) => {
    expect(apiNamespaceProblem(value)).toBe('"api.namespace" must be a string like "loopress-api/v1"')
  })
})

describe('apiNamespaceProblem, WordPress core namespaces', () => {
  it.each(['wp/v2', 'wp-site-health/v1'])('refuses %s', (value) => {
    expect(apiNamespaceProblem(value)).toContain('WordPress core')
  })
})
