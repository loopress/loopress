import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {restDelete, restGet, restPost, restPut, uniqueSlug} from './helpers/rest.js'

// A push that changes the rewrite slug of a post type or a taxonomy already on the site warns
// that its old URLs will 404, with the site's real permalink front. The unit tests mock the
// `permalink_structure` read and the registered arguments: here both come from WordPress, and
// the URLs are fetched to check the warning tells the truth.

function writeDeclared(projectDir: string, dir: string, slug: string, args: Record<string, unknown>): void {
  mkdirSync(join(projectDir, dir), {recursive: true})
  writeFileSync(join(projectDir, dir, `${slug}.json`), JSON.stringify(args, null, 2) + '\n')
}

const STRUCTURE = 'loopress/v1/options/permalink_structure'

let originalStructure: string | undefined
const declared: Array<{kind: 'cpt' | 'taxonomy'; slug: string}> = []

// A permalink front (`/blog/`), so the warning has to compute it the way WP_Rewrite does.
test.beforeEach(async ({request, runCli, wp}) => {
  const read = await restGet(request, wp, STRUCTURE)
  expect(read.ok(), await read.text()).toBe(true)
  originalStructure = ((await read.json()) as {value: string}).value
  expect((await restPut(request, wp, STRUCTURE, {value: '/blog/%postname%/'})).ok()).toBe(true)
  await runCli(['cpt', 'push', '--overwrite'])
  await runCli(['taxonomy', 'push', '--overwrite'])
})

// The structure goes back first: the `rm` that follows flushes the rewrite rules with it.
test.afterEach(async ({request, runCli, wp}) => {
  if (originalStructure !== undefined) await restPut(request, wp, STRUCTURE, {value: originalStructure})
  originalStructure = undefined
  for (const {kind, slug} of declared.splice(0)) await runCli([kind, 'rm', slug, '--yes'])
})

test('cpt push warns that the old URLs under the permalink front 404 after a rewrite slug change, and they do', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = uniqueSlug('e2e')
  declared.push({kind: 'cpt', slug})
  const args = {labels: {name: 'E2E Books', singular_name: 'E2E Book'}, public: true, rewrite: {slug: `old-${slug}`}, show_in_rest: true, supports: ['title']}
  writeDeclared(projectDir, 'cpt', slug, args)

  // A post type new to the site had no URLs to lose.
  const first = await runCli(['cpt', 'push'])
  expect(first.exitCode, output(first)).toBe(0)
  expect(output(first)).not.toContain('will return 404')

  const post = await restPost(request, wp, `wp/v2/${slug}`, {slug: 'first-book', status: 'publish', title: 'First book'})
  expect(post.ok(), await post.text()).toBe(true)
  expect((await request.get(`${wp.url}/blog/old-${slug}/first-book/`)).status()).toBe(200)

  writeDeclared(projectDir, 'cpt', slug, {...args, rewrite: {slug: `new-${slug}`}})
  const renamed = await runCli(['cpt', 'push'])
  expect(renamed.exitCode, output(renamed)).toBe(0)
  expect(output(renamed)).toContain(`/blog/old-${slug}/ will return 404 after this push. Add a redirect:`)

  // The old address no longer serves the post: WordPress answers it with a 404, or guesses the
  // new one and redirects there (redirect_guess_404_permalink), never with a 200.
  expect((await request.get(`${wp.url}/blog/old-${slug}/first-book/`, {maxRedirects: 0})).status()).not.toBe(200)
  expect((await request.get(`${wp.url}/blog/new-${slug}/first-book/`)).status()).toBe(200)

  // Pushing the same arguments again changes no URL, so nothing to warn about.
  const again = await runCli(['cpt', 'push'])
  expect(again.exitCode, output(again)).toBe(0)
  expect(output(again)).not.toContain('will return 404')
})

test('taxonomy push warns for a term archive outside the permalink front when with_front is false', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = uniqueSlug('e2etax')
  declared.push({kind: 'taxonomy', slug})
  const args = {labels: {name: 'E2E Topics', singular_name: 'E2E Topic'}, object_type: ['post'], public: true, rewrite: {slug: `old-${slug}`, with_front: false}, show_in_rest: true}
  writeDeclared(projectDir, 'taxonomies', slug, args)
  expect((await runCli(['taxonomy', 'push'])).exitCode).toBe(0)

  const term = await restPost(request, wp, `wp/v2/${slug}`, {name: 'Baking', slug: 'baking'})
  expect(term.ok(), await term.text()).toBe(true)
  const termId = ((await term.json()) as {id: number}).id
  // A term archive with no post in it is still served: WordPress answers 404 only for an unknown term.
  const postInTerm = await restPost(request, wp, 'wp/v2/posts', {[slug]: [termId], status: 'publish', title: 'E2E Bread'})
  expect(postInTerm.ok(), await postInTerm.text()).toBe(true)
  const postId = ((await postInTerm.json()) as {id: number}).id
  expect((await request.get(`${wp.url}/old-${slug}/baking/`)).status()).toBe(200)

  try {
    writeDeclared(projectDir, 'taxonomies', slug, {...args, rewrite: {slug: `new-${slug}`, with_front: false}})
    const renamed = await runCli(['taxonomy', 'push', '--json'])
    expect(renamed.exitCode, output(renamed)).toBe(0)
    // --json carries the warning as brokenUrls, outside the permalink front since with_front is false.
    const result = JSON.parse(renamed.stdout) as {brokenUrls?: Array<{path: string}>}
    expect(result.brokenUrls).toEqual([expect.objectContaining({path: `/old-${slug}/`})])

    expect((await request.get(`${wp.url}/old-${slug}/baking/`, {maxRedirects: 0})).status()).not.toBe(200)
    expect((await request.get(`${wp.url}/new-${slug}/baking/`)).status()).toBe(200)
  } finally {
    await restDelete(request, wp, `wp/v2/posts/${postId}?force=true`)
  }
})
