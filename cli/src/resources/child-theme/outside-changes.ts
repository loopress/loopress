import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'

import type {WpClient} from '../../adapters/wordpress/wp-client.js'
import type {ResourceState} from '../../core/diff-state.js'

import {CHILD_THEME_ENDPOINT, type ChildTheme, type OutsideChange} from './format.js'

// Files added, edited or deleted by hand in the child theme's folder on the server. A push replaces
// that whole folder, so they are found and saved first (rule 6).

// A file of the child theme with its content in base64, whatever it holds.
export type ServerFile = {content: string; path: string}

export function sha256Base64(content: string): string {
  return createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex')
}

// The outside changes a push would undo. `sent`: the paths it writes, `same` the ones it leaves on the
// site as they are there (the change is already in the project). A file deleted on the server only
// counts when the push brings it back.
export function undoneByPush(child: ChildTheme, {same, sent}: {same: ReadonlySet<string>; sent: ReadonlySet<string>}): OutsideChange[] {
  return (child.outsideChanges ?? []).filter(({path, status}) => (status === 'deleted' ? sent.has(path) : !same.has(path)))
}

export function nameOutsideChanges(changes: OutsideChange[]): string {
  return changes.map(({path, status}) => `${path} (${status})`).join(', ')
}

// The content of the added and edited files, for the push's rollback snapshot. Throws when one cannot
// be saved as the push read it: replacing it would lose it.
export async function readServerFiles(wp: WpClient, child: ChildTheme, changes: OutsideChange[]): Promise<ServerFile[]> {
  const wanted = changes.filter((change) => change.status !== 'deleted').map((change) => change.path)
  if (wanted.length === 0) return []
  const {files} = await wp.get<{files: ServerFile[]}>(`${CHILD_THEME_ENDPOINT}/files`)
  const byPath = new Map(files.map((file) => [file.path, file]))
  const saved = wanted.flatMap((path) => {
    const file = byPath.get(path)
    return file && sha256Base64(file.content) === child.files?.[path] ? [{content: file.content, path}] : []
  })
  const missing = wanted.filter((path) => saved.every((file) => file.path !== path))
  if (missing.length > 0) {
    throw new Error(
      `These files of ${child.stylesheet} cannot be saved for a rollback, so nothing was pushed: ${missing.join(', ')}. ` +
        'They are links, unreadable, too large (loopress_max_file_bytes and loopress_max_files_total_bytes filters), or named with a backslash, or changed just now. Move them out of the child theme, then push again.',
    )
  }

  return saved
}

// Reported as a template or a part, with its markup.
export function isTemplateFile(path: string): boolean {
  return /^(?:templates|parts)\/[^/]+\.html$/u.test(path)
}

// The outside changes as the two sides of a comparison: what the server holds, and what Loopress last
// wrote. Templates and parts have their own.
export function outsideChangeStates(child: ChildTheme): {pushed: ResourceState; site: ResourceState} {
  const unreadable = new Set(unreadableFiles(child))
  const changes = (child.outsideChanges ?? []).filter(({path}) => !isTemplateFile(path) && !unreadable.has(path))
  return {
    pushed: new Map(changes.flatMap(({path, pushed}) => (pushed === undefined ? [] : [[path, {sha256: pushed}]]))),
    site: new Map(changes.flatMap(({path, status}) => (status === 'deleted' ? [] : [[path, {sha256: child.files?.[path]}]]))),
  }
}

// Two environments, on every file changed by hand on either: one listed by only one of them may hold
// the same content on the other.
export function compareOutsideFiles(left: ChildTheme, right: ChildTheme): {left: ResourceState; right: ResourceState} {
  const unreadable = new Set(unreadableFiles(left, right))
  const paths = outsidePaths([left, right]).filter((path) => !unreadable.has(path))
  const state = (child: ChildTheme): ResourceState =>
    new Map(paths.flatMap((path) => (child.files?.[path] === undefined ? [] : [[path, {sha256: child.files[path]}]])))
  return {left: state(left), right: state(right)}
}

function outsidePaths(children: ChildTheme[]): string[] {
  const paths = children.flatMap((child) => (child.outsideChanges ?? []).map(({path}) => path))
  return [...new Set(paths)].filter((path) => !isTemplateFile(path))
}

// The files whose content cannot be compared: there on both sides, unreadable on one. A file only one
// side has is a difference, whatever it holds. Without `right`, the other side is the last push.
export function unreadableFiles(left: ChildTheme, right?: ChildTheme): string[] {
  const added = new Set((left.outsideChanges ?? []).filter(({status}) => status === 'added').map(({path}) => path))
  const isUnreadable = (path: string): boolean => {
    const own = left.files?.[path]
    if (!right) return own === 'unreadable' && !added.has(path)
    const other = right.files?.[path]
    return own !== undefined && other !== undefined && (own === 'unreadable' || other === 'unreadable')
  }

  return outsidePaths(right ? [left, right] : [left]).filter((path) => isUnreadable(path)).toSorted((a, b) => a.localeCompare(b))
}

export function noBaselineMessage(site: string): string {
  return `The last push recorded no file hashes on ${site} (an older plugin), so an edit made there by hand to some files of the child theme cannot be seen. The next push records them.`
}

export function noOutsideCheckMessage(site: string): string {
  return `${site} runs a Loopress plugin that does not report every file of the child theme: a file added or edited there by hand cannot be seen, and a push replaces it. Update Loopress Full.`
}
