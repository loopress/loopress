import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import pMap from 'p-map'
import {z} from 'zod'

import {RESOURCE_BEHAVIORS} from '../resources/behaviors.js'
import {getAcfKey} from '../utils/acf-format.js'
import {writeBlock} from '../utils/block-format.js'
import {CPT_SPEC, type DeclaredTypeSpec, fileExtension, formatDeclaredFile, META_SPEC, PATTERN_SPEC, ROLE_SPEC, TAXONOMY_SPEC} from '../utils/declared-type-format.js'
import {getFormId, getFormTitle} from '../utils/form-format.js'
import {defaultReadonlyFor, type LocalOption, optionFileName} from '../utils/option-format.js'
import {themeStylesFileName} from '../utils/theme-styles-format.js'
import {toSlug} from '../utils/to-slug.js'
import {type Materializer, snapshotRecord, writeJson} from './snapshot-files.js'

const SNAPSHOT_OPTION = z.object({autoload: z.string(), value: z.unknown()})

// value is the whole form JSON (minus `modified`/`modified_gmt`), the same shape `form pull`
// writes verbatim; `form push` re-sends it as-is.
async function form(id: string, value: unknown, dir: string): Promise<void> {
  const data = snapshotRecord(id, value)
  const formId = getFormId(data) ?? Number(id)
  const slug = toSlug(getFormTitle(data), 'untitled')
  await writeJson(join(dir, `${formId}-${slug}.json`), data)
}

// id is `<type>/<key>` (see resource-state.ts's acfProvider); value is the whole ACF export
// object (minus `modified`), already carrying its own `key`.
async function acf(id: string, value: unknown, dir: string): Promise<void> {
  const separator = id.indexOf('/')
  const type = id.slice(0, separator)
  const data = snapshotRecord(id, value)
  const key = getAcfKey(data) ?? id.slice(separator + 1)
  await writeJson(join(dir, type, `${key}.json`), data)
}

// api/hook: id is the filename (possibly nested, `/`-joined); value is the raw PHP file text.
async function phpFile(id: string, value: unknown, dir: string): Promise<void> {
  const filePath = join(dir, `${id}.php`)
  await mkdir(dirname(filePath), {recursive: true})
  await writeFile(filePath, String(value))
}

// block: id is the slug, value the folder's files (file name => text).
async function block(id: string, value: unknown, dir: string): Promise<void> {
  const files = snapshotRecord(id, value)
  await writeBlock(dir, {files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, String(content)])), slug: id})
}

// `value` is `{autoload, value}` (resource-state.ts's optionsProvider deliberately drops
// `readonly`: it's a local policy flag with no WordPress counterpart). Restoring it as writable
// by default would silently lift that protection for a rollback that happens to include a
// dangerous option (siteurl, home, ...); defaulting to the same policy `option add` itself uses
// keeps a rolled-back option exactly as protected as a freshly tracked one, never less.
async function option(id: string, value: unknown, dir: string): Promise<void> {
  const {autoload, value: optionValue} = SNAPSHOT_OPTION.parse(value)
  const local: LocalOption = {autoload, name: id, readonly: defaultReadonlyFor(id), value: optionValue}
  await writeJson(join(dir, optionFileName(id)), local)
}

// id is the stylesheet slug; value is `{settings, styles}` (canonicalGlobalStyles' shape).
async function themeStyles(id: string, value: unknown, dir: string): Promise<void> {
  await writeJson(join(dir, themeStylesFileName(id)), value)
}

// id is the slug, value the bare register_*() arguments (resource-state.ts's declaredTypeProvider),
// written in the spec's file format like `<resource> pull` does.
function declaredType(spec: DeclaredTypeSpec): Materializer {
  return async (id, value, dir) => {
    await writeFile(join(dir, `${id}${fileExtension(spec)}`), formatDeclaredFile(spec, snapshotRecord(id, value)))
  }
}

const MATERIALIZERS: Record<string, Materializer> = {
  acf,
  route: phpFile,
  block,
  cpt: declaredType(CPT_SPEC),
  form,
  hook: phpFile,
  menu: RESOURCE_BEHAVIORS.menu.rollback,
  meta: declaredType(META_SPEC),
  option,
  pattern: declaredType(PATTERN_SPEC),
  role: declaredType(ROLE_SPEC),
  snippet: RESOURCE_BEHAVIORS.snippet.rollback,
  taxonomy: declaredType(TAXONOMY_SPEC),
  'theme-style': themeStyles,
}

// Writes a snapshot's state back to `dir` in the exact on-disk layout `<resource> pull` would
// have produced, so the existing `<resource> push` command can push it unmodified: a rollback
// is push() applied to an archived state instead of the current local files.
export async function materializeSnapshot(resource: string, state: Record<string, unknown>, dir: string): Promise<void> {
  const materialize = MATERIALIZERS[resource]
  if (!materialize) throw new Error(`Rollback is not supported for "${resource}".`)

  await mkdir(dir, {recursive: true})
  await pMap(Object.entries(state), ([id, value]) => materialize(id, value, dir), {concurrency: 1})
}
