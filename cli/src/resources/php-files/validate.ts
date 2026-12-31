import {readFile} from 'node:fs/promises'
import {join, relative, sep} from 'node:path'

import type {ResourceValidator} from '../../adapters/files/validate-files.js'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {unreadablePhpWarnings} from '../../utils/php-source.js'
import {filenameProblems, phpFileProblems, type PhpFilesResource} from './spec.js'

// Recursive: both routes/ and hooks/ files can live in a nested path-segment directory
// (invoice-pdf/[order_id].php, content/filters.php), a non-recursive scan would silently
// never check those.
export function phpFilesValidator(spec: Pick<PhpFilesResource, 'emptyFileMessage' | 'filenamePattern' | 'invalidFilenameHint' | 'localWarnings' | 'validateWarnings'>): ResourceValidator {
  return async (dir, problems, _dirOf, warnings) => {
    const entries = await readdirTolerant(dir, {recursive: true, withFileTypes: true})
    // parentPath is the entry's actual containing directory, which only equals `dir` itself
    // for a top-level file: recursive readdir() nests entry.name to the basename alone, so
    // join(dir, entry.name) would silently point at the wrong (top-level) path for anything
    // one level deep or more.
    const filePaths = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.php')).map((entry) => join(entry.parentPath, entry.name))
    const files = await Promise.all(filePaths.map(async (filePath) => ({content: await readFile(filePath, 'utf8'), filePath})))

    for (const {content, filePath} of files) {
      const filename = relative(dir, filePath).replaceAll(sep, '/').replace(/\.php$/u, '')
      if (content.trim() === '') {
        problems.push({file: filePath, message: spec.emptyFileMessage})
        // Filling the file in would not be enough: its name is checked now, not on the next run.
        for (const message of filenameProblems(spec, filename)) problems.push({file: filePath, message})
        continue
      }

      // The same checks push runs, so a file that passes here doesn't fail there.
      for (const message of phpFileProblems(spec, filename, content)) problems.push({file: filePath, message})
      for (const message of [...unreadablePhpWarnings(filename, content), ...(spec.localWarnings?.(filename, content) ?? []), ...(spec.validateWarnings?.(filename, content) ?? [])]) warnings?.push({file: filePath, message})
    }

    return files.length
  }
}
