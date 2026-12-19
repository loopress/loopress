import {Flags} from '@oclif/core'

import {ACF, BLOCK, CPT, FORM, HOOK, MENU, META, OPTION, PAGE, PATTERN, ROLE, ROUTE, SNIPPET, TAXONOMY, THEME_STYLE} from '../resources/index.js'

// One singular id per resource, shared by every command taking `--only` / `--skip`
// (`lps dev`, `lps diff`, `lps push`). Each command accepts the subset it can act on.
export const RESOURCE_IDS = [
  'plugin',
  'composer',
  CPT.id,
  TAXONOMY.id,
  META.id,
  ROLE.id,
  ACF.id,
  ROUTE.id,
  HOOK.id,
  BLOCK.id,
  FORM.id,
  PATTERN.id,
  'template',
  'part',
  'css',
  THEME_STYLE.id,
  PAGE.id,
  MENU.id,
  OPTION.id,
  SNIPPET.id,
] as const

export type ResourceId = (typeof RESOURCE_IDS)[number]

// Comma-separated or repeated: `--only a,b`, `--only a --only b`, or both.
export function selectionFlags(noun: string, valid: readonly string[]): {only: ReturnType<typeof Flags.string>; skip: ReturnType<typeof Flags.string>} {
  return {
    only: Flags.string({description: `Only ${noun} these resources (comma-separated or repeated): ${valid.join(', ')}`, multiple: true}),
    skip: Flags.string({description: `${noun.charAt(0).toUpperCase()}${noun.slice(1)} every resource except these (comma-separated or repeated)`, multiple: true}),
  }
}

// Splits the raw flag values and rejects any id outside `valid`.
export function parseSelectionFlag(raw: string[] | undefined, flagName: 'only' | 'skip', valid: readonly string[], fail: (message: string) => never): string[] {
  return (raw ?? [])
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      // `api` was renamed `route`: still accepted, with a warning. To remove at 1.0.
      if (value === 'api' && valid.includes('route')) {
        process.stderr.write('Warning: `--' + flagName + ' api` is now `--' + flagName + ' route`, the old name will be removed at 1.0\n')
        return 'route'
      }

      if (!valid.includes(value)) fail(`Unknown resource "${value}" in --${flagName}. Valid resources: ${valid.join(', ')}`)
      return value
    })
}

// `only` narrows `all`, `skip` then removes from whatever that is, so a combined
// `--only=a,b --skip=b` reads as: a, b, then drop b. The result always follows `all`'s order.
export function selectResources<T extends string>(all: readonly T[], only: readonly string[] = [], skip: readonly string[] = []): T[] {
  return all.filter((id) => (only.length === 0 || only.includes(id)) && !skip.includes(id))
}
