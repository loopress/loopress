import {readFile} from 'node:fs/promises'
import {join, parse} from 'node:path'

import type {ResourceValidator} from '../../adapters/files/validate-files.js'

import {decodeUtf8} from '../../adapters/files/load-files.js'
import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {errorMessage, isRecord} from '../../utils/narrow.js'
import {parseType} from './format.js'
import {loadSnippets} from './load.js'

// The sidecar `file`, checked for what loadSnippets does not report.
async function checkSidecar(dir: string, file: string, listing: string[], problems: Parameters<ResourceValidator>[1]): Promise<void> {
  const filePath = join(dir, file)
  // An unreadable sidecar reads as empty, reported as not valid JSON like a broken one.
  const bytes = await readFile(filePath).catch(() => new Uint8Array())
  let raw: string
  try {
    raw = decodeUtf8(bytes)
  } catch (error) {
    // Beside a code file, loadSnippets has reported it already.
    const stem = file.slice(0, -'.json'.length)
    if (listing.every((other) => other === file || parse(other).name !== stem)) problems.push({file: filePath, message: errorMessage(error)})
    return
  }

  let meta: unknown
  try {
    meta = JSON.parse(raw)
  } catch {
    problems.push({file: filePath, message: 'not valid JSON'})
    return
  }

  if (!isRecord(meta)) {
    problems.push({file: filePath, message: 'expected a JSON object'})
    return
  }

  if (meta.type !== undefined && parseType(meta.type) === null) {
    problems.push({file: filePath, message: `"type": ${JSON.stringify(meta.type)} is not one of css, html, js, php, text`})
  }

  if (meta.id !== undefined && !Number.isSafeInteger(meta.id)) {
    problems.push({file: filePath, message: '"id" must be an integer'})
  }
}

export const validateSnippets: ResourceValidator = async (dir, problems) => {
  const listing = await readdirTolerant(dir)
  if (listing.length === 0) return 0

  // loadSnippets reports unreadable files and unparseable sidecars through onSkip.
  let snippets
  try {
    snippets = await loadSnippets(dir, (message) => {
      problems.push({file: dir, message})
    })
  } catch (error) {
    problems.push({file: dir, message: errorMessage(error)})
    return 0
  }

  // loadSnippets coerces an invalid `type` to the extension default rather than failing, so
  // check the raw sidecars for a bogus enum value the schema would reject.
  const sidecars = listing.filter((file) => file.endsWith('.json'))
  await Promise.all(sidecars.map(async (file) => checkSidecar(dir, file, listing, problems)))

  return snippets.length + sidecars.length
}
