import type {APIRequestContext} from '@playwright/test'

import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test, type WpCredentials} from './helpers/environment.js'
import {restDelete, restGet, restPost, restPut, uniqueSlug} from './helpers/rest.js'

// The same promises for every resource, each time on two items: with a single one, a push that
// writes one item twice, or a rollback that forgets the second, looks right. What the site holds
// is read from the site after every command, never deduced from what the command printed. The
// per-resource specs keep what is specific to each one.

type Context = {projectDir: string; request: APIRequestContext; wp: WpCredentials}

type Case = {
  // The id `lps diff --json` gives an item. Unset when it is the slug.
  diffId?: (projectDir: string, slug: string) => string
  // Changes one item on the site, like an edit in wp-admin. Unset for a resource whose items are
  // locked there (pages).
  edit?: (context: Context, slug: string, marker: string) => Promise<{ok(): boolean}>
  kind: string
  prefix: string
  // One item as the site has it now, as text.
  read: (context: Context, slug: string) => Promise<string>
  // Takes the item off the shared site. Without it, `lps <kind> rm`.
  remove?: (context: Context, slug: string) => Promise<unknown>
  // Writes the local file of one item, `marker` being what tells a version from another.
  write: (projectDir: string, slug: string, marker: string) => void
}

const MARKER = /marker-(?:one|two|outside)/u

function writeFile(projectDir: string, dir: string, file: string, content: string): void {
  mkdirSync(join(projectDir, dir), {recursive: true})
  writeFileSync(join(projectDir, dir, file), content)
}

async function text({request, wp}: Context, path: string): Promise<string> {
  const response = await restGet(request, wp, path)
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true)
  return response.text()
}

// One item of a list endpoint.
async function item(context: Context, path: string, key: string, value: string): Promise<string> {
  const items = JSON.parse(await text(context, path)) as Array<Record<string, unknown>>
  return JSON.stringify(items.find((candidate) => candidate[key] === value) ?? null)
}

// post-types, taxonomies, post-meta, roles, patterns: one `{slug, args}` per item.
function declared(kind: string, dir: string, endpoint: string, args: (marker: string) => object): Pick<Case, 'edit' | 'kind' | 'read' | 'write'> {
  return {
    edit: async ({request, wp}, slug, marker) => restPost(request, wp, endpoint, {args: args(marker), slug}),
    kind,
    read: async (context, slug) => item(context, endpoint, 'slug', slug),
    write(projectDir, slug, marker) {
      writeFile(projectDir, dir, `${slug}.json`, JSON.stringify(args(marker)))
    },
  }
}

function phpSource(kind: 'hook' | 'route', slug: string, marker: string): string {
  const className = `E2eEvery${slug.replaceAll(/[^a-z\d]/gu, '')}`
  const body =
    kind === 'route'
      ? `#[\\Loopress\\Api\\Attribute\\Permission(public: true)]\nfinal class ${className}\n{\n    public function get(): array\n    {\n        return ['${marker}'];\n    }\n}\n`
      : `final class ${className}\n{\n    #[\\Loopress\\Hooks\\Attribute\\Action('init')]\n    public function run(): void\n    {\n        // ${marker}\n    }\n}\n`
  return `<?php\n\ndeclare(strict_types=1);\n\n${body}`
}

function phpFiles(kind: 'hook' | 'route', dir: string, endpoint: string): Case {
  return {
    edit: async ({request, wp}, slug, marker) => restPut(request, wp, endpoint, {content: phpSource(kind, slug, marker), filename: slug}),
    kind,
    prefix: 'e2e-every-',
    read: async (context, slug) => item(context, endpoint, 'filename', slug),
    write(projectDir, slug, marker) {
      writeFile(projectDir, dir, `${slug}.php`, phpSource(kind, slug, marker))
    },
  }
}

function menu(slug: string, marker: string): object {
  const link = {children: [], classes: [], description: '', object: null, objectSlug: null, target: '', title: marker, type: 'custom', url: '/every', xfn: ''}
  return {items: [link], name: `E2E ${slug}`, slug}
}

function fieldGroup(slug: string, marker: string): object {
  const location = [[{operator: '==', param: 'post_type', value: 'post'}]]
  return {active: true, description: marker, fields: [], key: `group_${slug}`, location, title: `E2E ${slug}`}
}

function blockFiles(slug: string, marker: string): Record<string, string> {
  return {
    'block.json': JSON.stringify({apiVersion: 3, name: `loopress/${slug}`, title: 'E2E every'}, null, 2) + '\n',
    'render.php': `<p>${marker}</p>\n`,
  }
}

// A pushed form is renamed `<id>-<slug>.json` and holds its id: the next version is written there.
function formFile(projectDir: string, slug: string): string | undefined {
  const dir = join(projectDir, 'forms')
  mkdirSync(dir, {recursive: true})
  return readdirSync(dir).find((file) => file.endsWith(`${slug}.json`))
}

function formId(projectDir: string, slug: string): number {
  return Number(formFile(projectDir, slug)?.split('-')[0])
}

const CASES: Case[] = [
  {
    async edit({request, wp}, slug, marker) {
      return restPut(request, wp, `loopress/v1/options/${slug}`, {value: marker})
    },
    kind: 'option',
    prefix: 'e2e_opt_every_',
    read: async (context, slug) => text(context, `loopress/v1/options/${slug}`),
    remove: async ({request, wp}, slug) => restDelete(request, wp, `loopress/v1/options/${slug}`),
    write(projectDir, slug, marker) {
      writeFile(projectDir, 'options', `${slug}.json`, JSON.stringify({autoload: 'off', name: slug, value: marker}))
    },
  },
  {...declared('cpt', 'cpt', 'loopress/v1/post-types', (marker) => ({labels: {name: marker}, public: true})), prefix: 'e2e'},
  {...declared('taxonomy', 'taxonomies', 'loopress/v1/taxonomies', (marker) => ({labels: {name: marker}, object_type: ['post'], public: true})), prefix: 'e2etax'},
  {...declared('role', 'roles', 'loopress/v1/roles', (marker) => ({capabilities: {read: true}, name: marker})), prefix: 'e2erole'},
  {...declared('meta', 'meta', 'loopress/v1/post-meta', (marker) => ({e2e_every: {description: marker, single: true, type: 'string'}})), prefix: 'e2em'},
  {
    kind: 'pattern',
    prefix: 'e2e-every-',
    read: async (context, slug) => item(context, 'loopress/v1/patterns', 'slug', slug),
    write(projectDir, slug, marker) {
      writeFile(projectDir, 'patterns', `${slug}.html`, `<!--\ntitle: E2E every\n-->\n<!-- wp:paragraph -->\n<p>${marker}</p>\n<!-- /wp:paragraph -->\n`)
    },
  },
  {
    diffId: (_projectDir, slug) => `menu/${slug}`,
    edit: async ({request, wp}, slug, marker) => restPost(request, wp, 'loopress/v1/menus', menu(slug, marker)),
    kind: 'menu',
    prefix: 'e2e-every-',
    read: async (context, slug) => item(context, 'loopress/v1/menus', 'slug', slug),
    remove: async ({request, wp}, slug) => restDelete(request, wp, `loopress/v1/menus/${slug}`),
    write(projectDir, slug, marker) {
      writeFile(projectDir, 'menus', `${slug}.json`, JSON.stringify(menu(slug, marker)))
    },
  },
  {
    diffId: (projectDir, slug) => String(formId(projectDir, slug)),
    edit: async ({projectDir, request, wp}, slug, marker) =>
      restPut(request, wp, `loopress/v1/forms/${formId(projectDir, slug)}`, {settings: {form_desc: marker, form_title: slug}}),
    kind: 'form',
    prefix: 'e2e-every-',
    read: async (context, slug) => text(context, `loopress/v1/forms/${formId(context.projectDir, slug)}`),
    async remove({projectDir, request, wp}, slug) {
      // Not pushed yet when the test failed before its first push: nothing to remove.
      const id = formId(projectDir, slug)
      return Number.isInteger(id) ? restDelete(request, wp, `loopress/v1/forms/${id}`) : undefined
    },
    write(projectDir, slug, marker) {
      const file = formFile(projectDir, slug)
      const form = file === undefined ? {} : (JSON.parse(readFileSync(join(projectDir, 'forms', file), 'utf8')) as object)
      writeFile(projectDir, 'forms', file ?? `${slug}.json`, JSON.stringify({...form, settings: {form_desc: marker, form_title: slug}}))
    },
  },
  {
    diffId: (_projectDir, slug) => `field-groups/group_${slug}`,
    edit: async ({request, wp}, slug, marker) => restPost(request, wp, 'loopress/v1/acf/field-groups', fieldGroup(slug, marker)),
    kind: 'acf',
    prefix: 'e2eevery',
    read: async (context, slug) => text(context, `loopress/v1/acf/field-groups/group_${slug}`),
    remove: async ({request, wp}, slug) => restDelete(request, wp, `loopress/v1/acf/field-groups/group_${slug}`),
    write(projectDir, slug, marker) {
      writeFile(projectDir, join('acf', 'field-groups'), `group_${slug}.json`, JSON.stringify(fieldGroup(slug, marker)))
    },
  },
  phpFiles('hook', 'hooks', 'loopress/v1/hook-files'),
  phpFiles('route', 'routes', 'loopress/v1/api-files'),
  {
    edit: async ({request, wp}, slug, marker) => restPut(request, wp, 'loopress/v1/block-files', {files: blockFiles(slug, marker), slug}),
    kind: 'block',
    prefix: 'e2e-every-',
    read: async (context, slug) => item(context, 'loopress/v1/block-files', 'slug', slug),
    write(projectDir, slug, marker) {
      for (const [file, content] of Object.entries(blockFiles(slug, marker))) writeFile(projectDir, join('blocks', slug), file, content)
    },
  },
  {
    kind: 'page',
    prefix: 'e2e-every-',
    async read({request, wp}, slug) {
      // The public URL: what a visitor gets.
      return (await request.get(`${wp.url}/${slug}/`)).text()
    },
    write(projectDir, slug, marker) {
      writeFile(projectDir, 'pages', `${slug}.html`, `<!--\ntitle: E2E every\nstatus: publish\n-->\n<p>${marker}</p>\n`)
    },
  },
]

for (const testCase of CASES) {
  const {diffId = (_projectDir: string, slug: string) => slug, edit, kind, prefix, read, remove, write} = testCase

  // The marker each item holds on the site, in order.
  const onSite = async (context: Context, slugs: string[]): Promise<Array<string | undefined>> => {
    const found: Array<string | undefined> = []
    for (const slug of slugs) found.push(MARKER.exec(await read(context, slug))?.[0])
    return found
  }

  test.describe(`lps ${kind}, two items at once`, () => {
    let slugs: string[] = []

    // What an earlier spec left on the shared site must not read as a change made outside
    // Loopress: an empty push records a clean starting point (hooks and routes refuse to prune
    // from an empty directory).
    test.beforeEach(async ({runCli}) => {
      slugs = [uniqueSlug(`${prefix}a`), uniqueSlug(`${prefix}b`)]
      await runCli([kind, 'push', '--overwrite', ...(kind === 'hook' || kind === 'route' ? ['--no-prune'] : [])])
    })

    test.afterEach(async ({projectDir, request, runCli, wp}) => {
      for (const slug of slugs) await (remove ? remove({projectDir, request, wp}, slug) : runCli([kind, 'rm', slug, '--yes']))
    })

    test('a dry run writes nothing, diff names both, push writes each one, rollback restores both', async ({
      projectDir,
      request,
      runCli,
      wp,
    }) => {
      test.setTimeout(90_000)
      const context = {projectDir, request, wp}
      const writeBoth = (marker: string): void => {
        for (const slug of slugs) write(projectDir, slug, marker)
      }

      writeBoth('marker-one')
      const first = await runCli([kind, 'push'])
      expect(first.exitCode, output(first)).toBe(0)
      expect(await onSite(context, slugs)).toEqual(['marker-one', 'marker-one'])

      writeBoth('marker-two')
      const dryRun = await runCli([kind, 'push', '--dry-run'])
      expect(dryRun.exitCode, output(dryRun)).toBe(0)
      expect(output(dryRun).match(/\[dry-run\] changed: /gu), output(dryRun)).toHaveLength(2)
      expect(await onSite(context, slugs)).toEqual(['marker-one', 'marker-one'])

      const diff = await runCli([kind, 'diff', '--json'])
      expect(diff.exitCode, output(diff)).toBe(1)
      const {resources} = JSON.parse(diff.stdout) as {resources: Record<string, {changed: Array<{id: string}>}>}
      const ids = slugs.map((slug) => diffId(projectDir, slug))
      expect(new Set(resources[kind].changed.map(({id}) => id)), diff.stdout).toEqual(new Set(ids))

      const second = await runCli([kind, 'push'])
      expect(second.exitCode, output(second)).toBe(0)
      expect(await onSite(context, slugs)).toEqual(['marker-two', 'marker-two'])

      const rollback = await runCli([kind, 'rollback', '--yes'])
      expect(rollback.exitCode, output(rollback)).toBe(0)
      expect(await onSite(context, slugs)).toEqual(['marker-one', 'marker-one'])
    })

    if (edit) {
      test('an edit made on the site since the last push stops the next one, which writes nothing', async ({projectDir, request, runCli, wp}) => {
        const context = {projectDir, request, wp}
        for (const slug of slugs) write(projectDir, slug, 'marker-one')
        const first = await runCli([kind, 'push'])
        expect(first.exitCode, output(first)).toBe(0)

        const edited = await edit(context, slugs[1], 'marker-outside')
        expect(edited.ok()).toBe(true)
        expect(await onSite(context, slugs)).toEqual(['marker-one', 'marker-outside'])

        for (const slug of slugs) write(projectDir, slug, 'marker-two')
        const refused = await runCli([kind, 'push'])
        expect(refused.exitCode, output(refused)).not.toBe(0)
        expect(output(refused)).toContain('--overwrite')
        expect(await onSite(context, slugs)).toEqual(['marker-one', 'marker-outside'])
      })
    }
  })
}
