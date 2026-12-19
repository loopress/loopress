import type {APIRequestContext} from '@playwright/test'

import {mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {type CliResult, expect, output, test, type WpCredentials} from './helpers/environment.js'
import {restDelete, restGet, uniqueSlug} from './helpers/rest.js'

// Every `rm` saves a snapshot of the site before deleting (removeWithSnapshot in core/base.ts), so
// `lps <resource> rollback` puts back what it deleted. This is the undo the rm prompt promises,
// and the only way back for an object whose file is already gone from the repo: each test deletes
// the local file before the rollback, then checks the object is live on WordPress again, read from
// WordPress core where it has a registry (post types, taxonomies, patterns, a public route).
// snippet-rm-rollback.spec.ts and block-sync.spec.ts cover the snippet and block cases, app is
// left out (it needs a built bundle, see app-sync.spec.ts).

type RunCli = (args: string[]) => Promise<CliResult>

type Context = {projectDir: string; request: APIRequestContext; runCli: RunCli; wp: WpCredentials}

type Case = {
  // Removes what a failed test left on the shared site.
  cleanup(context: Context, slug: string): Promise<void>
  // Writes the local files for `slug` and pushes them. Returns the files to delete before the rm.
  create(context: Context, slug: string): Promise<string[]>
  // The resource under test: re-baselined before the test, removed then rolled back by it.
  kind: string
  name: string
  // Whether WordPress has the object.
  onSite(context: Context, slug: string): Promise<boolean>
  prefix: string
}

function writeFile(projectDir: string, dir: string, file: string, content: string): string {
  mkdirSync(join(projectDir, dir), {recursive: true})
  const path = join(projectDir, dir, file)
  writeFileSync(path, content)
  return path
}

function writeJson(projectDir: string, dir: string, slug: string, value: unknown): string {
  return writeFile(projectDir, dir, `${slug}.json`, JSON.stringify(value, null, 2) + '\n')
}

async function push(runCli: RunCli, kind: string): Promise<void> {
  const result = await runCli([kind, 'push'])
  expect(result.exitCode, output(result)).toBe(0)
}

async function listed(runCli: RunCli, kind: string): Promise<Array<Record<string, unknown>>> {
  const result = await runCli([kind, 'list', '--json'])
  expect(result.exitCode, output(result)).toBe(0)
  return JSON.parse(result.stdout) as Array<Record<string, unknown>>
}

// A hooks/ file is require()d on every request: a reused class name could hit a stale OPcache copy.
function phpClass(kind: 'hook' | 'route', slug: string): string {
  const className = `E2eRmRollback${slug.replaceAll(/[^a-z\d]/giu, '')}`
  return kind === 'route'
    ? `<?php\n\ndeclare(strict_types=1);\n\nuse Loopress\\Api\\Attribute\\Permission;\n\n#[Permission(public: true)]\nfinal class ${className}\n{\n    public function get(): array\n    {\n        return ['slug' => '${slug}'];\n    }\n}\n`
    : `<?php\n\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Action;\n\nfinal class ${className}\n{\n    #[Action('init')]\n    public function run(): void\n    {\n    }\n}\n`
}

const CASES: Case[] = [
  {
    async cleanup({runCli}, slug) {
      await runCli(['cpt', 'rm', slug, '--yes'])
    },
    async create({projectDir, runCli}, slug) {
      const file = writeJson(projectDir, 'cpt', slug, {labels: {name: 'E2E Rm Rollback'}, public: true, show_in_rest: true, supports: ['title']})
      await push(runCli, 'cpt')
      return [file]
    },
    kind: 'cpt',
    name: 'a post type',
    async onSite({request, wp}, slug) {
      return (await restGet(request, wp, `wp/v2/types/${slug}`)).ok()
    },
    prefix: 'e2e',
  },
  {
    async cleanup({runCli}, slug) {
      await runCli(['taxonomy', 'rm', slug, '--yes'])
    },
    async create({projectDir, runCli}, slug) {
      const file = writeJson(projectDir, 'taxonomies', slug, {
        labels: {name: 'E2E Rm Rollback'},
        object_type: ['post'],
        public: true,
        show_in_rest: true,
      })
      await push(runCli, 'taxonomy')
      return [file]
    },
    kind: 'taxonomy',
    name: 'a taxonomy',
    async onSite({request, wp}, slug) {
      return (await restGet(request, wp, `wp/v2/taxonomies/${slug}`)).ok()
    },
    prefix: 'e2etax',
  },
  {
    async cleanup({runCli}, slug) {
      await runCli(['role', 'rm', slug, '--yes'])
    },
    async create({projectDir, runCli}, slug) {
      const file = writeJson(projectDir, 'roles', slug, {capabilities: {read: true}, name: 'E2E Rm Rollback'})
      await push(runCli, 'role')
      return [file]
    },
    kind: 'role',
    name: 'a role',
    async onSite({runCli}, slug) {
      return (await listed(runCli, 'role')).some((item) => item.slug === slug && item.source === 'loopress')
    },
    prefix: 'e2erole',
  },
  {
    async cleanup({runCli}, slug) {
      await runCli(['pattern', 'rm', slug, '--yes'])
    },
    async create({projectDir, runCli}, slug) {
      const file = writeFile(
        projectDir,
        'patterns',
        `${slug}.html`,
        '<!--\ntitle: E2E Rm Rollback\ncategories: banner\n-->\n<!-- wp:paragraph -->\n<p>rm rollback</p>\n<!-- /wp:paragraph -->\n',
      )
      await push(runCli, 'pattern')
      return [file]
    },
    kind: 'pattern',
    name: 'a block pattern',
    async onSite({request, wp}, slug) {
      // WordPress core's own pattern registry, independent of the Loopress endpoints.
      const registered = await restGet(request, wp, 'wp/v2/block-patterns/patterns')
      return ((await registered.json()) as Array<{name: string}>).some((pattern) => pattern.name === `loopress/${slug}`)
    },
    prefix: 'e2e-pattern-',
  },
  {
    // meta/<post-type>.json declares keys on a throwaway Loopress post type of its own (see
    // meta-sync.spec.ts): the post type stays, only its keys are removed and rolled back.
    async cleanup({runCli}, slug) {
      await runCli(['meta', 'rm', slug, '--yes'])
      await runCli(['cpt', 'rm', slug, '--yes'])
    },
    async create({projectDir, runCli}, slug) {
      writeJson(projectDir, 'cpt', slug, {labels: {name: 'E2E Meta Host'}, public: true, show_in_rest: true, supports: ['title', 'custom-fields']})
      await push(runCli, 'cpt')
      const file = writeJson(projectDir, 'meta', slug, {e2e_rating: {show_in_rest: true, single: true, type: 'number'}})
      await push(runCli, 'meta')
      return [file]
    },
    kind: 'meta',
    name: 'the meta keys of a post type',
    async onSite({runCli}, slug) {
      return (await listed(runCli, 'meta')).some((item) => item.postType === slug && item.key === 'e2e_rating')
    },
    prefix: 'e2em',
  },
  {
    async cleanup({request, wp}, slug) {
      await restDelete(request, wp, `loopress/v1/options/${slug}`)
    },
    // `option rm` untracks the local file itself, so there is nothing left for the test to delete.
    async create({projectDir, runCli}, slug) {
      writeJson(projectDir, 'options', slug, {autoload: 'off', name: slug, value: 'rm rollback'})
      await push(runCli, 'option')
      return []
    },
    kind: 'option',
    name: 'an option',
    async onSite({request, wp}, slug) {
      const response = await restGet(request, wp, `loopress/v1/options/${slug}`)
      return response.ok() && ((await response.json()) as {value: unknown}).value === 'rm rollback'
    },
    // Avoids every name pattern the plugin refuses to read as a likely secret (_key, token, ...).
    prefix: 'e2e_opt_rm_',
  },
  {
    async cleanup({runCli}, slug) {
      await runCli(['route', 'rm', slug, '--yes'])
    },
    async create({projectDir, runCli}, slug) {
      const file = writeFile(projectDir, 'routes', `${slug}.php`, phpClass('route', slug))
      await push(runCli, 'route')
      return [file]
    },
    kind: 'route',
    name: 'a public REST route',
    async onSite({request, wp}, slug) {
      // No Authorization header: the route is public, so this is the code running for any visitor.
      const response = await request.get(`${wp.url}/wp-json/loopress-api/v1/${slug}`)
      return response.status() === 200 && ((await response.json()) as {slug: string}).slug === slug
    },
    prefix: 'e2e-rmrb-',
  },
  {
    async cleanup({runCli}, slug) {
      await runCli(['hook', 'rm', slug, '--yes'])
    },
    async create({projectDir, runCli}, slug) {
      const file = writeFile(projectDir, 'hooks', `${slug}.php`, phpClass('hook', slug))
      await push(runCli, 'hook')
      return [file]
    },
    kind: 'hook',
    name: 'a hook file',
    async onSite({runCli}, slug) {
      const list = await runCli(['hook', 'list'])
      return list.exitCode === 0 && list.stdout.includes(slug)
    },
    prefix: 'e2e-rmrb-',
  },
]

for (const testCase of CASES) {
  test.describe(`lps ${testCase.kind} rm, then rollback`, () => {
    let slug = ''

    // The tests share one site: what an earlier test changed there leaves the resource drifted since
    // its last push, which a fresh checkout's push refuses to overwrite. An empty push records a clean
    // starting point (--no-prune: the PHP-file resources refuse to prune from an empty directory).
    test.beforeEach(async ({runCli}) => {
      slug = uniqueSlug(testCase.prefix)
      const baseline = ['hook', 'route'].includes(testCase.kind) ? ['--overwrite', '--no-prune'] : ['--overwrite']
      if (testCase.kind === 'meta') await runCli(['cpt', 'push', '--overwrite'])
      if (testCase.kind !== 'option') await runCli([testCase.kind, 'push', ...baseline])
    })

    test.afterEach(async ({projectDir, request, runCli, wp}) => {
      await testCase.cleanup({projectDir, request, runCli, wp}, slug)
    })

    test(`puts back ${testCase.name} that rm deleted, with no file left in the repo`, async ({projectDir, request, runCli, wp}) => {
      const context = {projectDir, request, runCli, wp}
      const files = await testCase.create(context, slug)
      expect(await testCase.onSite(context, slug)).toBe(true)

      for (const file of files) rmSync(file)
      const rm = await runCli([testCase.kind, 'rm', slug, '--yes'])
      expect(rm.exitCode, output(rm)).toBe(0)
      expect(output(rm)).toContain(`Undo with \`lps ${testCase.kind} rollback\`.`)
      expect(await testCase.onSite(context, slug)).toBe(false)

      const rollback = await runCli([testCase.kind, 'rollback', '--yes'])
      expect(rollback.exitCode, output(rollback)).toBe(0)
      expect(rollback.stdout).toContain('Rolled back')
      expect(await testCase.onSite(context, slug)).toBe(true)
    })
  })
}
