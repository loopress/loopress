import {join} from 'node:path'

import {readLocalHtmlFiles} from '../../adapters/files/html-files.js'
import {checkJsonDir, type ResourceValidator} from '../../adapters/files/validate-files.js'
import {declaredFileChecker, type DeclaredTypeSpec, fileExtension} from '../../core/declared-type-format.js'

// A JSON file is checked like every JSON directory, then by the spec. A file in its own format
// (patterns: HTML) follows the same directory rules as pages (flat, .html only), then the same
// checks as `<resource> push`.
export function declaredTypeValidator(spec: DeclaredTypeSpec): ResourceValidator {
  const check = declaredFileChecker(spec)
  if (spec.file === undefined) {
    return async (dir, problems, _dirOf, warnings) =>
      checkJsonDir(dir, problems, declaredFileChecker(spec, (file, message) => {
        warnings?.push({file, message})
      }))
  }

  return async (dir, problems) => {
    const {files, problems: found} = await readLocalHtmlFiles(
      dir,
      (slug, raw) => {
        check(raw, join(dir, `${slug}${fileExtension(spec)}`))
      },
      {
        message: `the file name must be 1 to ${spec.slugMaxLength} lowercase letters, digits, "_" or "-"`,
        pattern: new RegExp(`^[a-z0-9_-]{1,${spec.slugMaxLength}}$`, 'u'),
      },
    )
    problems.push(...found)
    return files.length + found.length
  }
}
