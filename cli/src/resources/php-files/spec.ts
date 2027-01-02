import type {ResourceDirKind} from '../../adapters/files/resource-dirs.js'

import {emptyFilterWarnings, idleHookWarnings, routePermissionWarnings, securityHookWarnings} from '../../adapters/files/hook-warnings.js'
import {firstTopLevelSideEffect, startsWithStrictTypes} from '../../utils/php-top-level.js'
import {HOOK, ROUTE} from './descriptor.js'

// api/ and hooks/ are the same thing from the CLI's point of view: a recursive directory of
// PHP files, one file per server-side unit (a REST route, a hook binding), pushed/pulled/
// listed verbatim. `lps <name> push`/`pull`/`list` differ only in wording and which endpoint
// they hit, so the whole body of each lives here as a factory, same shape as
// `resourceDiffCommand` in diff-command.ts.
export type PhpFilesResource = {
  // 'route' | 'hook': the `lps <cliName> …` verb, used to build the examples, its resource id.
  cliName: string
  dirKind: ResourceDirKind
  // What `lps validate` reports for a file with nothing in it.
  emptyFileMessage: string
  // Exact wording of `lps <name> list`'s "nothing found" line ("No REST route files found").
  emptyListMessage: string
  endpoint: string
  // Client-side mirror of the server's own allowlist; a malformed name becomes an accurate
  // error without a round-trip that could only fail.
  filenamePattern: RegExp
  // The part after `Invalid filename "<name>": ` explaining the allowed shape.
  invalidFilenameHint: string
  // 'REST routes' | 'hooks': "Pushing <label> to", "Pulling <label> from", "All <label> pushed."
  label: string
  listDescription: string
  // Advice on a file's source that the site doesn't give: printed by every push and `lps validate`.
  localWarnings?: (filename: string, content: string) => string[]
  // Plural head noun for counts: 'route file' -> "3 route files".
  noun: string
  // Passed to removeOrphanedFiles: "<n> local file(s) <orphanReason>: …".
  orphanReason: string
  // 'API' | 'Hooks': "<pathLabel> path: <dir>".
  pathLabel: string
  // 'route directory' | 'hooks directory': the `[PATH]` arg description reads "Path to <pathNoun>".
  pathNoun: string
  pullDescription: string
  pushDescription: string
  rmDescription: string
  // Advice on a file's source, printed by a dry run (a real push prints what the site returns).
  sourceWarnings?: (filename: string, content: string) => string[]
  // api only: the REST namespace the routes register under lives in loopress.json (api.namespace),
  // pushed before the routes and written back by pull.
  syncsNamespace?: boolean
  // The heading of its `lps diff` section.
  title: string
  // Advice printed by `lps validate` alone: a choice that works, not worth a line on every push.
  validateWarnings?: (filename: string, content: string) => string[]
}

// Mirrors wordpress-plugin FileWriter::DECLARE_PATTERN / withGuard(): the server rejects both
// an absent declare(strict_types=1); and one that appears more than once (it needs a single
// unambiguous insertion point for the ABSPATH guard). Matching "exactly once" here, not just
// presence, so a file that would still fail server-side doesn't falsely pass this check.
const DECLARE_PATTERN = /declare\s*\(\s*strict_types\s*=\s*1\s*\)\s*;/gu

// What push checks on a route or hook file before sending it (the server rejects the same):
// shared with `lps validate`. The server still runs what needs WordPress (PHP syntax, class-name
// collisions), so passing these doesn't guarantee the push.
// `filename`: the path under the resource dir, without `.php`.
export function filenameProblems(spec: Pick<PhpFilesResource, 'filenamePattern' | 'invalidFilenameHint'>, filename: string): string[] {
  return spec.filenamePattern.test(filename) ? [] : [`Invalid filename "${filename}": ${spec.invalidFilenameHint}`]
}

export function phpFileProblems(spec: Pick<PhpFilesResource, 'filenamePattern' | 'invalidFilenameHint'>, filename: string, content: string): string[] {
  const problems = filenameProblems(spec, filename)

  const declareCount = content.match(DECLARE_PATTERN)?.length ?? 0
  if (declareCount !== 1) {
    const reason = declareCount === 0 ? 'is missing' : 'appears more than once'
    problems.push(`${filename}.php: "declare(strict_types=1);" ${reason}, it must appear exactly once as the first statement`)
  } else if (!startsWithStrictTypes(content)) {
    problems.push(`${filename}.php: "declare(strict_types=1);" must be the first statement, right after <?php (one in a comment doesn't count)`)
  }

  const sideEffect = firstTopLevelSideEffect(content)
  if (sideEffect?.toLowerCase() === 'function') {
    problems.push(`${filename}.php: a function outside the class: make it a method (static if needed)`)
  } else if (sideEffect !== null) {
    problems.push(
      `${filename}.php: code outside the class (${sideEffect}) would run at load time, move it into the class. ` +
        "Don't add an ABSPATH guard: the plugin adds one on push.",
    )
  }

  return problems
}

// A kebab-case path segment, or a dynamic one like [order_id].
const ROUTE_SEGMENT = String.raw`(?:[a-z0-9-]+|\[[A-Za-z_]\w*\])`

export const API_FILES_RESOURCE: PhpFilesResource = {
  cliName: ROUTE.id,
  dirKind: ROUTE.id,
  emptyFileMessage: 'REST route file is empty',
  emptyListMessage: 'No REST route files found',
  endpoint: 'loopress/v1/api-files',
  // Mirrors ApiFilesController::isValidFilename(): kebab-case segments or a bracketed dynamic
  // segment like [order_id], joined by '/', and never a root "index" (api/index.php is
  // reserved; a nested orders/index.php is the /orders route). The last segment may end in ".vN".
  filenamePattern: new RegExp(String.raw`^(?!index(?:\.v\d+)?$)${ROUTE_SEGMENT}(?:/${ROUTE_SEGMENT})*(?:\.v[1-9]\d*)?$`, 'u'),
  invalidFilenameHint:
    'each path segment must be lowercase letters, digits, and hyphens, or a bracketed dynamic segment like "[order_id]" (e.g. "invoice-pdf/[order_id].php"), and a root "index.php" is reserved: name the file, or nest it (orders/index.php is the /orders route). The file name may end in a version suffix, as in "search.v2.php"',
  label: 'REST routes',
  listDescription: 'List REST routes on WordPress',
  noun: 'route file',
  orphanReason: 'whose route no longer exists on WordPress',
  pathLabel: 'Routes',
  pathNoun: 'route directory',
  pullDescription: 'Pull REST routes from WordPress',
  pushDescription: 'Push REST routes to WordPress, removing the ones deleted locally',
  rmDescription: 'Remove a REST route from WordPress',
  syncsNamespace: true,
  title: 'REST routes',
  validateWarnings: routePermissionWarnings,
}

export const HOOK_FILES_RESOURCE: PhpFilesResource = {
  cliName: HOOK.id,
  dirKind: HOOK.id,
  emptyFileMessage: 'Hook file is empty',
  emptyListMessage: 'No hook files found',
  endpoint: 'loopress/v1/hook-files',
  // Mirrors HookFilesController::isValidFilename(): kebab-case segments joined by '/', no
  // bracketed dynamic-segment alternative (a hook slug is never a URL path), and no "index" as the
  // last segment: the site's directory listing skips every index.php, its own anti-listing guard.
  filenamePattern: /^(?!(?:.*\/)?index$)[a-z0-9-]+(?:\/[a-z0-9-]+)*$/u,
  invalidFilenameHint:
    'each path segment must be lowercase letters, digits, and hyphens (e.g. "content-filters.php" or "content/filters.php"), and no file can be named "index.php", at any depth: WordPress would never load it (index.php is the directory guard), so name it after what it does',
  label: 'hooks',
  listDescription: 'List hooks (actions, filters, cron) on WordPress',
  localWarnings: (filename, content) => [...idleHookWarnings(filename, content), ...emptyFilterWarnings(filename, content)],
  noun: 'hook file',
  orphanReason: 'no longer present on WordPress',
  pathLabel: 'Hooks',
  pathNoun: 'hooks directory',
  pullDescription: 'Pull hooks from WordPress',
  pushDescription: 'Push hooks to WordPress, removing the ones deleted locally',
  rmDescription: 'Remove a hook from WordPress',
  sourceWarnings: securityHookWarnings,
  title: 'Hooks',
}
