import {readdir, readFile} from 'node:fs/promises'
import {basename, extname, join} from 'node:path'

import {errorCode, errorMessage} from '../../utils/narrow.js'
import {withoutExcluded} from './exclude.js'

// The flat folders of `<slug>.html` files with an optional comment header: pages, templates,
// parts and the declared types stored as HTML.

// Which file names a flat `<slug>.html` folder accepts, and what to say when one doesn't match.
export type SlugRule = {message: string; pattern: RegExp}

export type PageProblem = {file: string; message: string}

export function formatPageProblems(problems: PageProblem[]): string {
  return problems.map((problem) => `${problem.file}: ${problem.message}`).join('\n  ')
}

// `legal-notice` -> `Legal notice`.
export function titleFromSlug(slug: string): string {
  const words = slug.split('-').filter(Boolean).join(' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

// Splits the optional `key: value` HTML comment header off `raw` (pages, templates, declared types).
export function parseHtmlHeader(raw: string, keys: readonly string[]): {body: string; meta: Record<string, string>} {
  const header = /^\s*<!--([\s\S]*?)-->\r?\n?/u.exec(raw)
  const meta: Record<string, string> = {}
  if (!header) return {body: raw, meta}
  // A comment opening with `wp:` or `/wp:` is block markup (a block editor export), not a header.
  if (/^\s*\/?wp:/u.test(header[1] ?? '')) return {body: raw, meta}

  for (const line of (header[1] ?? '').split(/\r?\n/u)) {
    if (line.trim() === '') continue
    const colon = line.indexOf(':')
    if (colon === -1) throw new Error(`header line "${line.trim()}" is not a "key: value" pair`)
    const key = line.slice(0, colon).trim()
    if (!keys.includes(key)) throw new Error(`unknown header key "${key}" (allowed: ${keys.join(', ')})`)
    meta[key] = line.slice(colon + 1).trim()
  }

  return {body: raw.slice(header[0].length), meta}
}

// Reads every page of `dir` and reports every problem at once instead of skipping bad files
// like the other resources do: a page push is declarative, so anything unexpected in the
// directory (a `.php`, a subdirectory, a bad header) must stop it before any network call.

// The directory rules of a flat folder of `<slug>.html` files (pages, templates, parts, patterns).
export async function readLocalHtmlFiles<T>(
  dir: string,
  parse: (slug: string, raw: string) => T,
  slugRule: SlugRule,
): Promise<{files: T[]; problems: PageProblem[]}> {
  let entries
  try {
    entries = withoutExcluded(dir, await readdir(dir, {withFileTypes: true}), (entry) => entry.name)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {files: [], problems: []}
    throw error
  }

  entries.sort((a, b) => a.name.localeCompare(b.name))
  // Read at once, reported in name order.
  const results = await Promise.all(
    entries
      .filter((entry) => !entry.name.startsWith('.'))
      .map(async (entry): Promise<{file: T} | {problem: PageProblem}> => {
        const filePath = join(dir, entry.name)
        if (!entry.isFile()) {
          return {problem: {file: filePath, message: `subdirectories are not supported, keep every file at the top of ${dir}`}}
        }

        if (extname(entry.name) !== '.html') return {problem: {file: filePath, message: `only .html files are allowed in ${dir}`}}

        const slug = basename(entry.name, '.html')
        if (!slugRule.pattern.test(slug)) return {problem: {file: filePath, message: slugRule.message}}

        try {
          return {file: parse(slug, await readFile(filePath, 'utf8'))}
        } catch (error) {
          return {problem: {file: filePath, message: errorMessage(error)}}
        }
      }),
  )

  const files: T[] = []
  const problems: PageProblem[] = []
  for (const result of results) {
    if ('problem' in result) problems.push(result.problem)
    else files.push(result.file)
  }

  return {files, problems}
}
