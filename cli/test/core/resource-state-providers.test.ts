import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {RESOURCE_STATE_PROVIDERS} from '../../src/core/resource-state.js'

describe('resource state providers', () => {
  it('each one is named, filed and extended as the commands expect', () => {
    expect(
      RESOURCE_STATE_PROVIDERS.map((p) => ({dirKind: p.dirKind, fileExtension: p.fileExtension, resource: p.resource, title: p.title})),
    ).toMatchInlineSnapshot(`
      [
        {
          "dirKind": "cpt",
          "fileExtension": ".json",
          "resource": "cpt",
          "title": "Post types",
        },
        {
          "dirKind": "taxonomy",
          "fileExtension": ".json",
          "resource": "taxonomy",
          "title": "Taxonomies",
        },
        {
          "dirKind": "meta",
          "fileExtension": ".json",
          "resource": "meta",
          "title": "Post meta",
        },
        {
          "dirKind": "role",
          "fileExtension": ".json",
          "resource": "role",
          "title": "Roles",
        },
        {
          "dirKind": "acf",
          "fileExtension": ".json",
          "resource": "acf",
          "title": "ACF",
        },
        {
          "dirKind": "route",
          "fileExtension": ".php",
          "resource": "route",
          "title": "REST routes",
        },
        {
          "dirKind": "hook",
          "fileExtension": ".php",
          "resource": "hook",
          "title": "Hooks",
        },
        {
          "dirKind": "block",
          "fileExtension": "",
          "resource": "block",
          "title": "Dynamic blocks",
        },
        {
          "dirKind": "form",
          "fileExtension": ".json",
          "resource": "form",
          "title": "Forms",
        },
        {
          "dirKind": "pattern",
          "fileExtension": ".html",
          "resource": "pattern",
          "title": "Patterns",
        },
        {
          "dirKind": "template",
          "fileExtension": ".html",
          "resource": "template",
          "title": "Templates",
        },
        {
          "dirKind": "part",
          "fileExtension": ".html",
          "resource": "part",
          "title": "Template parts",
        },
        {
          "dirKind": "theme-style",
          "fileExtension": ".json",
          "resource": "theme-style",
          "title": "Theme styles",
        },
        {
          "dirKind": "app",
          "fileExtension": undefined,
          "resource": "app",
          "title": "Apps",
        },
        {
          "dirKind": "page",
          "fileExtension": undefined,
          "resource": "page",
          "title": "Pages",
        },
        {
          "dirKind": "menu",
          "fileExtension": ".json",
          "resource": "menu",
          "title": "Menus",
        },
        {
          "dirKind": "option",
          "fileExtension": ".json",
          "resource": "option",
          "title": "Options",
        },
        {
          "dirKind": "snippet",
          "fileExtension": undefined,
          "resource": "snippet",
          "title": "Snippets",
        },
      ]
    `)
  })

  it('maps an item id to its file, where the id is not the path', () => {
    const byResource = (name: string) => RESOURCE_STATE_PROVIDERS.find((p) => p.resource === name)
    expect(byResource('menu')?.fileName?.('menu-locations')).toBe('menu-locations.json')
    expect(byResource('menu')?.fileName?.('menu/main')).toBe('main.json')
    expect(byResource('menu')?.fileName?.('other')).toBeUndefined()
    expect(byResource('theme-style')?.fileName?.('twentytwentyfive')).toMatch(/^twentytwentyfive.+\.json$/u)
  })

  it('reads the site through the endpoints the plugin serves', async () => {
    const seen: Record<string, string[]> = {}
    await Promise.all(
      RESOURCE_STATE_PROVIDERS.map(async (provider) => {
      const calls: string[] = []
      seen[provider.resource] = calls
      const record = async (method: string, path: string) => {
        calls.push(`${method} ${path}`)
        return []
      }

      const wp = {
        get: async (path: string) => record('get', path),
        getAll: async (path: string) => record('getAll', path),
        post: async (path: string) => record('post', path),
      }
      try {
        const dir = mkdtempSync(join(tmpdir(), 'lps-rs-'))
        await provider.remote(wp as never, () => {}, dir)
      } catch {
        calls.push('(throws on an empty site)')
      }
      }),
    )

    expect(seen).toMatchInlineSnapshot(`
      {
        "acf": [
          "get loopress/v1/acf/field-groups",
          "get loopress/v1/acf/post-types",
          "get loopress/v1/acf/taxonomies",
          "get loopress/v1/acf/options-pages",
        ],
        "app": [
          "get loopress/v1/apps",
        ],
        "block": [
          "get loopress/v1/block-files",
        ],
        "cpt": [
          "get loopress/v1/post-types",
        ],
        "form": [
          "get loopress/v1/forms",
        ],
        "hook": [
          "get loopress/v1/hook-files",
        ],
        "menu": [
          "get loopress/v1/menus",
          "get loopress/v1/menu-locations",
        ],
        "meta": [
          "get loopress/v1/post-meta",
        ],
        "option": [],
        "page": [
          "get loopress/v1/pages",
        ],
        "part": [
          "get loopress/v1/child-theme",
          "(throws on an empty site)",
        ],
        "pattern": [
          "get loopress/v1/patterns",
        ],
        "role": [
          "get loopress/v1/roles",
        ],
        "route": [
          "get loopress/v1/api-files",
        ],
        "snippet": [
          "get loopress/v1/snippets",
        ],
        "taxonomy": [
          "get loopress/v1/taxonomies",
        ],
        "template": [
          "get loopress/v1/child-theme",
          "(throws on an empty site)",
        ],
        "theme-style": [
          "get wp/v2/themes",
          "(throws on an empty site)",
        ],
      }
    `)
  })
})
