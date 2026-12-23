import {basename} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {loadFiles} from '../../adapters/files/load-files.js'
import {omit, readJson} from '../../adapters/state/json-state.js'
import {isRecord} from '../../utils/narrow.js'
import {FORM_ENDPOINT, formatStrippedStrings, getFormId, getFormTitle, sanitizeForm, strippedStrings} from './format.js'

// A WPForms form is a WP post; `modified`/`modified_gmt` move on every edit.
const FORM_VOLATILE_KEYS = ['modified', 'modified_gmt'] as const

// A form as the state compares it, from a single-form read too: that one also carries the
// `revision` the list leaves out, bookkeeping only.
export function canonicalRemoteForm(form: Record<string, unknown>): Record<string, unknown> {
  return omit(form, [...FORM_VOLATILE_KEYS, 'revision'])
}

// The form plugin's own JSON (WPForms today) round-trips untouched through pull/push, so
// (minus save timestamps) the whole object is the compared value, same "deliberately loose"
// stance as format.ts.
export const formStateProvider: ResourceStateProvider = {
  dirKind: 'form',
  fileExtension: '.json',
  async local(dir, onWarn) {
    const entries = await loadFiles<{file: string; value: Record<string, unknown>}>(dir, {
      extension: '.json',
      onSkip: onWarn,
      parse: (raw, filePath) => ({file: basename(filePath, '.json'), value: readJson(raw)}),
    })
    const state: ResourceState = new Map()
    for (const {file, value} of entries) {
      const formId = getFormId(value)
      state.set(formId === null ? `local:${file}` : String(formId), omit(value, FORM_VOLATILE_KEYS))
      // Said even when the site already holds the stripped copy (no drift): `form push` refuses
      // this file without --overwrite.
      const stripped = strippedStrings(value)
      if (stripped.length > 0) onWarn(`A push would strip active content: ${formatStrippedStrings(getFormTitle(value), stripped)}`)
    }

    return state
  },
  // The site strips active content (`<script>`, `<style>`, `on*=`) from every pushed string, so a
  // file holding some is compared as what the site would store: `form diff` and the push preview
  // show what a push would remove from the site. `local` warns about the file either way.
  matchSite(local) {
    return new Map([...local].map(([id, value]) => [id, isRecord(value) ? sanitizeForm(value) : value]))
  },
  async remote(wp) {
    const raw = await wp.get<Array<Record<string, unknown>>>(FORM_ENDPOINT)
    const state: ResourceState = new Map()
    for (const form of raw) {
      const formId = getFormId(form)
      if (formId !== null) state.set(String(formId), omit(form, FORM_VOLATILE_KEYS))
    }

    return state
  },
  resource: 'form',
  title: 'Forms',
}
