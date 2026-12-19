import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {ResourceValidator} from '../../adapters/files/validate-files.js'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {errorMessage, isRecord} from '../../utils/narrow.js'
import {parseType} from './format.js'
import {loadSnippets} from './load.js'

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
  // An unreadable sidecar reads as '', reported as not valid JSON like a broken one.
  const raws = await Promise.all(
    sidecars.map(async (file) => {
      const filePath = join(dir, file)
      return {filePath, raw: await readFile(filePath, 'utf8').catch(() => '')}
    }),
  )
  for (const {filePath, raw} of raws) {
    let meta: unknown
    try {
      meta = JSON.parse(raw)
    } catch {
      problems.push({file: filePath, message: 'not valid JSON'})
      continue
    }

    if (!isRecord(meta)) {
      problems.push({file: filePath, message: 'expected a JSON object'})
      continue
    }

    if (meta.type !== undefined && parseType(meta.type) === null) {
      problems.push({file: filePath, message: `"type": ${JSON.stringify(meta.type)} is not one of css, html, js, php, text`})
    }

    if (meta.id !== undefined && !Number.isSafeInteger(meta.id)) {
      problems.push({file: filePath, message: '"id" must be an integer'})
    }
  }

  return snippets.length + sidecars.length
}
