import {describe, expect, it} from 'vitest'

import {apiNamespaceProblem, DEFAULT_API_NAMESPACE, fileNamespace, localApiNamespace} from '../../src/resources/api-namespace.js'
import {API_FILES_RESOURCE, filenameProblems} from '../../src/resources/php-files/spec.js'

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

describe('fileNamespace', () => {
  it.each([
    ['search', 'acme/v1'],
    ['search.v2', 'acme/v2'],
    ['orders/[order_id].v10', 'acme/v10'],
    ['orders.v2/search', 'acme/v1'],
  ])('puts %s under %s', (filename, namespace) => {
    expect(fileNamespace('acme/v1', filename)).toBe(namespace)
  })
})

describe('route file names', () => {
  it.each(['search.v2', 'orders/[order_id].v2', 'orders/index.v2'])('accepts %s', (filename) => {
    expect(filenameProblems(API_FILES_RESOURCE, filename)).toEqual([])
  })

  it.each(['index.v2', 'search.v0', 'search.2', 'orders.v2/search'])('refuses %s', (filename) => {
    expect(filenameProblems(API_FILES_RESOURCE, filename)).toHaveLength(1)
  })
})

describe('apiNamespaceProblem, reserved namespace', () => {
  it("refuses Loopress's own namespace", () => {
    expect(apiNamespaceProblem('loopress/v1')).toBe(`"route.namespace" cannot be "loopress/v1": it is reserved for Loopress's own endpoints`)
  })
})

describe('apiNamespaceProblem, not a string', () => {
  it.each([[42], [null], [['loopress-api/v1']]])('refuses %j with the type message', (value) => {
    expect(apiNamespaceProblem(value)).toBe('"route.namespace" must be a string like "loopress-api/v1"')
  })
})

describe('apiNamespaceProblem, WordPress core namespaces', () => {
  it.each(['wp/v2', 'wp-site-health/v1'])('refuses %s', (value) => {
    expect(apiNamespaceProblem(value)).toContain('WordPress core')
  })
})

describe('writtenNamespace, api.namespace renamed route.namespace', () => {
  it('reads route.namespace, and api.namespace when route is absent', () => {
    expect(localApiNamespace({route: {namespace: 'a/v1'}})).toBe('a/v1')
    expect(localApiNamespace({api: {namespace: 'b/v1'}})).toBe('b/v1')
    expect(localApiNamespace({api: {namespace: 'b/v1'}, route: {namespace: 'a/v1'}})).toBe('a/v1')
    expect(localApiNamespace({})).toBe(DEFAULT_API_NAMESPACE)
  })
})
