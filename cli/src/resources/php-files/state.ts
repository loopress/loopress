import {relative, sep} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'
import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'
import type {PhpFilesResource} from './spec.js'

import {loadFiles} from '../../adapters/files/load-files.js'

function filesToState(files: Array<{content: string; filename: string}>): ResourceState {
  const state: ResourceState = new Map()
  for (const file of files) state.set(file.filename, file.content)
  return state
}

// routes/ and hooks/ are both just a recursive directory of PHP files whose text is compared
// verbatim (line diff on change), no server-side normalization to undo. Only the directory
// kind, the endpoint and the labels differ.
export function phpFilesStateProvider(spec: Pick<PhpFilesResource, 'cliName' | 'dirKind' | 'endpoint' | 'title'>): ResourceStateProvider {
  return {
    dirKind: spec.dirKind,
    fileExtension: '.php',
    async local(dir, onWarn) {
      return filesToState(
        await loadFiles<{content: string; filename: string}>(dir, {
          extension: '.php',
          onSkip: onWarn,
          parse: (raw, filePath) => ({
            content: raw,
            filename: relative(dir, filePath).slice(0, -'.php'.length).split(sep).join('/'),
          }),
          recursive: true,
        }),
      )
    },
    async remote(wp) {
      return filesToState(await wp.get<Array<{content: string; filename: string}>>(spec.endpoint))
    },
    resource: spec.cliName,
    title: spec.title,
  }
}
