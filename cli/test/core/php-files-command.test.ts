import {describe, expect, it} from 'vitest'

import {
  API_FILES_RESOURCE,
  API_NAMESPACE_ENDPOINT,
  formatRuntimeError,
  HOOK_FILES_RESOURCE,
  phpFileProblems,
  PruneRefusedError,
} from '../../src/core/php-files-command.js'

describe('phpFileProblems', () => {
  it('asks for a method when a function is declared outside the class', () => {
    expect(phpFileProblems(API_FILES_RESOURCE, 'hello', '<?php\ndeclare(strict_types=1);\nfunction foo() {}\nfinal class Hello {}\n')).toEqual([
      'hello.php: a function outside the class: make it a method (static if needed)',
    ])
  })

  it('accepts a declaration-only file', () => {
    expect(phpFileProblems(API_FILES_RESOURCE, 'hello', '<?php\ndeclare(strict_types=1);\nfinal class Hello {}\n')).toEqual([])
  })

  it('requires declare(strict_types=1) to be the first statement', () => {
    expect(phpFileProblems(API_FILES_RESOURCE, 'hello', '<?php\nnamespace App;\ndeclare(strict_types=1);\nfinal class Hello {}\n')).toEqual([
      'hello.php: "declare(strict_types=1);" must be the first statement, right after <?php (one in a comment doesn\'t count)',
    ])
  })

  it('explains code outside the class', () => {
    expect(phpFileProblems(API_FILES_RESOURCE, 'hello', "<?php\ndeclare(strict_types=1);\ndefined('ABSPATH') || exit;\nfinal class Hello {}\n")).toEqual([
      "hello.php: code outside the class (defined) would run at load time, move it into the class. Don't add an ABSPATH guard: the plugin adds one on push.",
    ])
  })
})

describe('filename patterns', () => {
  const accepts = (pattern: RegExp, names: string[]) => names.filter((name) => pattern.test(name))

  it('routes: kebab-case or bracketed segments, never a root index', () => {
    expect(
      accepts(API_FILES_RESOURCE.filenamePattern, ['orders', 'a-b-1', 'orders/[order_id]', '[id]', 'a/b/c', 'orders/index', 'index/x', 'Orders', 'a_b', 'a//b', '/a', 'a/', '[1a]', '[a-b]', 'a b', 'index', '']),
    ).toEqual(['orders', 'a-b-1', 'orders/[order_id]', '[id]', 'a/b/c', 'orders/index', 'index/x'])
  })

  it('hooks: kebab-case segments only, never an index file at any depth', () => {
    expect(accepts(HOOK_FILES_RESOURCE.filenamePattern, ['filters', 'content/filters', 'index', 'content/index', 'index/content-filters', 'index-x', 'a_b', '[id]', 'A', 'a//b', '/a', 'a/', 'x y', ''])).toEqual([
      'filters',
      'content/filters',
      'index/content-filters',
      'index-x',
    ])
  })

  it('names the endpoints, directories and wording of each resource', () => {
    expect(API_NAMESPACE_ENDPOINT).toBe('loopress/v1/api-namespace')
    expect(API_FILES_RESOURCE).toMatchObject({cliName: 'route', dirKind: 'route', endpoint: 'loopress/v1/api-files', label: 'REST routes', noun: 'route file', pathLabel: 'Routes', syncsNamespace: true})
    expect(HOOK_FILES_RESOURCE).toMatchObject({cliName: 'hook', dirKind: 'hook', endpoint: 'loopress/v1/hook-files', label: 'hooks', noun: 'hook file', pathLabel: 'Hooks'})
    expect(HOOK_FILES_RESOURCE.syncsNamespace).toBeUndefined()
    expect(API_FILES_RESOURCE.emptyListMessage).toBe('No REST route files found')
    expect(HOOK_FILES_RESOURCE.emptyListMessage).toBe('No hook files found')
    expect(API_FILES_RESOURCE.orphanReason).toBe('whose route no longer exists on WordPress')
    expect(HOOK_FILES_RESOURCE.orphanReason).toBe('no longer present on WordPress')
    expect(API_FILES_RESOURCE.pathNoun).toBe('route directory')
    expect(HOOK_FILES_RESOURCE.pathNoun).toBe('hooks directory')
    expect(API_FILES_RESOURCE.listDescription).toBe('List REST routes on WordPress')
    expect(API_FILES_RESOURCE.pullDescription).toBe('Pull REST routes from WordPress')
    expect(API_FILES_RESOURCE.pushDescription).toBe('Push REST routes to WordPress, removing the ones deleted locally')
    expect(API_FILES_RESOURCE.rmDescription).toBe('Remove a REST route from WordPress')
    expect(HOOK_FILES_RESOURCE.listDescription).toBe('List hooks (actions, filters, cron) on WordPress')
    expect(HOOK_FILES_RESOURCE.pullDescription).toBe('Pull hooks from WordPress')
    expect(HOOK_FILES_RESOURCE.pushDescription).toBe('Push hooks to WordPress, removing the ones deleted locally')
    expect(HOOK_FILES_RESOURCE.rmDescription).toBe('Remove a hook from WordPress')
    expect(HOOK_FILES_RESOURCE.invalidFilenameHint).toBe('each path segment must be lowercase letters, digits, and hyphens (e.g. "content-filters.php" or "content/filters.php"), and no file can be named "index.php", at any depth: WordPress would never load it (index.php is the directory guard), so name it after what it does')
    expect(API_FILES_RESOURCE.invalidFilenameHint).toContain('a root "index.php" is reserved')
  })
})

describe('formatRuntimeError', () => {
  it('says which callback threw, with the right article', () => {
    expect(formatRuntimeError({at: '2026-01-01', message: 'boom', method: 'run', type: 'action'})).toBe('run() threw while running as an action, last at 2026-01-01: boom')
    expect(formatRuntimeError({at: 'now', message: 'x', method: 'f', type: 'filter'})).toBe('f() threw while running as a filter, last at now: x')
    expect(formatRuntimeError({at: 'now', message: 'x', method: 'c', type: 'cron'})).toBe('c() threw while running as a cron, last at now: x')
  })

  it('PruneRefusedError is named', () => {
    expect(new PruneRefusedError('x').name).toBe('PruneRefusedError')
  })
})
