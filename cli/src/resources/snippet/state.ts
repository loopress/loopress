import {basename} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {causeOf, errorCode} from '../../utils/narrow.js'
import {normalizeSnippet, SNIPPETS_ENDPOINT, stripPhpOpeningTag, unsupportedLocation} from './format.js'
import {loadSnippets} from './load.js'

// `id` becomes the map key; a missing `description` reads as ''. A PHP
// snippet's `code` has its leading `<?php` stripped on both sides: `snippet pull` re-adds it
// for editor friendliness, WordPress stores only the body. Other types keep it, it's content.
function canonicalSnippet(snippet: {
  active: boolean
  code: string
  description?: string | undefined
  insertMethod: string
  location: string
  name: string
  priority: number
  shortcodeAttributes: string[]
  tags: string[]
  type: string
}): Record<string, unknown> {
  return {
    active: snippet.active,
    code: snippet.type === 'php' ? stripPhpOpeningTag(snippet.code) : snippet.code,
    description: snippet.description ?? '',
    insertMethod: snippet.insertMethod,
    location: snippet.location,
    name: snippet.name,
    priority: snippet.priority,
    shortcodeAttributes: [...snippet.shortcodeAttributes],
    tags: [...snippet.tags],
    type: snippet.type,
  }
}

export const snippetStateProvider: ResourceStateProvider = {
  dirKind: 'snippet',
  async local(dir, onWarn, wp) {
    const state: ResourceState = new Map()

    let snippets
    try {
      snippets = await loadSnippets(dir, onWarn, wp)
    } catch (error) {
      // A directory that was never created is "nothing tracked locally", the same tolerance
      // loadFiles/readdirTolerant already have; loadSnippets wraps the ENOENT in its own Error.
      if (errorCode(causeOf(error)) === 'ENOENT') return state
      throw error
    }

    for (const snippet of snippets) {
      const id = snippet.id === undefined ? `local:${basename(snippet.path)}` : String(snippet.id)
      state.set(id, canonicalSnippet(snippet))
    }

    return state
  },
  async remote(wp) {
    const raw = await wp.get<Array<Record<string, unknown>>>(SNIPPETS_ENDPOINT)
    const state: ResourceState = new Map()
    for (const item of raw) {
      // Never pulled (see unsupportedLocation()), so not reported as missing from the repo.
      if (unsupportedLocation(item) !== null) continue
      const snippet = normalizeSnippet(item)
      state.set(String(snippet.id), canonicalSnippet(snippet))
    }

    return state
  },
  resource: 'snippet',
  title: 'Snippets',
}
