import {cpSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {restGet, uniqueSlug} from './helpers/rest.js'

// Every write to an environment of type "production" (a resource push, rm or rollback, the aggregate push)
// needs an explicit confirmation: --yes alone, outside a recognized CI, is refused, and so is the
// hidden flag `lps push` hands its steps. The environment points at the same test site (plain
// HTTP, which a production client would refuse): the guard answers before any request is made,
// and each test checks the site was left as it was.

type Config = {projects: {e2e: {environments: Record<string, Record<string, string>>}}}

// ci-info, behind the CLI's CI detection, skips every provider check when CI is "false": no
// GITHUB_ACTIONS, GITLAB_CI or other variable inherited from the runner can authorize --yes.
const OUTSIDE_CI = {CI: 'false'}

function writeCpt(projectDir: string, slug: string, label: string): void {
  mkdirSync(join(projectDir, 'cpt'), {recursive: true})
  writeFileSync(
    join(projectDir, 'cpt', `${slug}.json`),
    JSON.stringify({labels: {name: label, singular_name: label}, public: true, show_in_rest: true, supports: ['title']}),
  )
}

async function typeName(request: Parameters<typeof restGet>[0], wp: Parameters<typeof restGet>[1], slug: string): Promise<string> {
  const response = await restGet(request, wp, `wp/v2/types/${slug}`)
  expect(response.ok()).toBe(true)
  return ((await response.json()) as {name: string}).name
}

// `url` overrides the site URL: a command that builds its WordPress client before the guard (a
// rollback reads the site's snapshots through it) refuses plain HTTP for production first.
function addProduction(homeDir: string, url?: string): void {
  const path = join(homeDir, '.config', 'loopress', 'config.json')
  const config = JSON.parse(readFileSync(path, 'utf8')) as Config
  const {local} = config.projects.e2e.environments
  config.projects.e2e.environments.production = {...local, name: 'production', type: 'production', url: url ?? local.url}
  writeFileSync(path, JSON.stringify(config, null, 2))
}

// These tests share one site: what an earlier test removed or edited there leaves the resource
// drifted since its last push, which a fresh checkout's push refuses to overwrite. An empty
// push records a clean starting point.
test.beforeEach(async ({runCli}) => {
  await runCli(['cpt', 'push', '--overwrite'])
})

let declared = ''

test.afterEach(async ({runCli}) => {
  if (declared) await runCli(['cpt', 'rm', declared, '--yes'])
  declared = ''
})

test('cpt rm --yes on a production environment outside CI is refused and the post type stays', async ({
  homeDir,
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = uniqueSlug('e2e')
  declared = slug
  writeCpt(projectDir, slug, 'E2E Guard')
  expect((await runCli(['cpt', 'push'])).exitCode).toBe(0)
  addProduction(homeDir)

  const refused = await runCli(['cpt', 'rm', slug, '--env', 'production', '--yes'], OUTSIDE_CI)

  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).toContain('--yes alone is not enough here')
  expect((await restGet(request, wp, `wp/v2/types/${slug}`)).ok()).toBe(true)
})

test('cpt push --yes on production outside CI is refused, also with the flag lps push passes its steps', async ({
  homeDir,
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = uniqueSlug('e2e')
  declared = slug
  writeCpt(projectDir, slug, 'E2E Before')
  expect((await runCli(['cpt', 'push'])).exitCode).toBe(0)
  addProduction(homeDir)
  writeCpt(projectDir, slug, 'E2E After')

  for (const flag of ['--yes', '--production-confirmed']) {
    const refused = await runCli(['cpt', 'push', '--env', 'production', flag], OUTSIDE_CI)
    expect(refused.exitCode, flag).not.toBe(0)
    expect(output(refused)).toContain('Target environment "production" is of type "production".')
  }

  expect(await typeName(request, wp, slug)).toBe('E2E Before')
})

test('the aggregate lps push on production outside CI is refused before any step touches the site', async ({
  homeDir,
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = uniqueSlug('e2e')
  declared = slug
  writeCpt(projectDir, slug, 'E2E Before')
  expect((await runCli(['cpt', 'push'])).exitCode).toBe(0)
  addProduction(homeDir)
  writeCpt(projectDir, slug, 'E2E After')

  const push = await runCli(['push', '--env', 'production', '--yes'], OUTSIDE_CI)
  expect(push.exitCode).not.toBe(0)
  expect(output(push)).toContain('--yes alone is not enough here')

  expect(await typeName(request, wp, slug)).toBe('E2E Before')
})

test('cpt rollback --yes on production outside CI is refused, and the post type keeps its last push', async ({
  homeDir,
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = uniqueSlug('e2e')
  declared = slug
  writeCpt(projectDir, slug, 'E2E Before')
  expect((await runCli(['cpt', 'push'])).exitCode).toBe(0)
  writeCpt(projectDir, slug, 'E2E After')
  expect((await runCli(['cpt', 'push'])).exitCode).toBe(0)
  // Over HTTPS: the rollback builds its client before reading the snapshots, and that client
  // refuses plain HTTP for production. The guard answers before any request, so the URL is
  // never contacted, and the test site keeps its last push either way.
  addProduction(homeDir, wp.url.replace(/^http:/u, 'https:'))
  // Rollback snapshots are stored per environment: hand the production environment the local
  // ones, so the rollback finds a snapshot without a request and reaches the guard.
  const snapshots = join(projectDir, '.loopress', 'snapshots', 'cpt')
  cpSync(join(snapshots, 'local'), join(snapshots, 'production'), {recursive: true})

  const refused = await runCli(['cpt', 'rollback', '--env', 'production', '--yes'], OUTSIDE_CI)

  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).toContain('--yes alone is not enough here')
  expect(output(refused)).not.toContain('Rolling back')
  expect(await typeName(request, wp, slug)).toBe('E2E After')
})
