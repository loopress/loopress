import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {type Materializer, snapshotRecord} from '../../adapters/files/snapshot-files.js'
import {toSlug} from '../../utils/to-slug.js'
import {buildMetaFile, buildSnippetFile, type NormalizedSnippet, normalizeSnippet, type SnippetType} from './format.js'

const SNIPPET_EXTENSIONS: Record<SnippetType, string> = {css: 'css', html: 'html', js: 'js', php: 'php', text: 'txt'}

// id: the snapshot's map key, a numeric WordPress id (snapshots only ever come from
// `provider.remote()`, which never produces the "local:<file>" placeholder ids a not-yet-pushed
// local file gets, see resource-state.ts). value: the canonical snippet fields resource-state.ts
// compares (no `id`, no `description`, `code` with its `<?php` tag already stripped), exactly
// what `normalizeSnippet` + `stripPhpOpeningTag` produce, so it plugs straight into the same
// `buildSnippetFile`/`buildMetaFile` pair `snippet pull` uses to write files.
export const materializeSnippet: Materializer = async (id, value, dir) => {
  const data = snapshotRecord(id, value)
  // normalizeSnippet would coerce it, writing a corrupted entry's code over the live snippet.
  if (typeof data.code !== 'string') throw new Error(`Snapshot entry "${id}" has a non-string "code".`)
  // normalizeSnippet is idempotent on its own output, so it narrows `data` without changing it.
  const normalized: NormalizedSnippet = {...normalizeSnippet(data), id: Number(id)}
  const ext = SNIPPET_EXTENSIONS[normalized.type]
  const base = `${normalized.id}-${toSlug(normalized.name)}`

  await mkdir(dir, {recursive: true})
  await writeFile(join(dir, `${base}.${ext}`), buildSnippetFile(normalized))
  await writeFile(join(dir, `${base}.json`), buildMetaFile(normalized))
}
