/* eslint-disable camelcase -- register_post_type() arguments are snake_case. */
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test} from './helpers/environment.js'
import {restGet, uniqueSlug} from './helpers/rest.js'

// `rm` on an environment of type "production" needs the production guard like a push does: --yes
// alone, outside a recognized CI, is refused. The environment points at the same test site (plain
// HTTP, which a production client would refuse): the guard answers before any request is made.

type Config = {projects: {e2e: {environments: Record<string, Record<string, string>>}}}

function addProduction(homeDir: string): void {
  const path = join(homeDir, '.config', 'loopress', 'config.json')
  const config = JSON.parse(readFileSync(path, 'utf8')) as Config
  config.projects.e2e.environments.production = {...config.projects.e2e.environments.local, name: 'production', type: 'production'}
  writeFileSync(path, JSON.stringify(config, null, 2))
}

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
  mkdirSync(join(projectDir, 'cpt'), {recursive: true})
  writeFileSync(
    join(projectDir, 'cpt', `${slug}.json`),
    JSON.stringify({labels: {name: 'E2E Guard', singular_name: 'E2E Guard'}, public: true, show_in_rest: true, supports: ['title']}),
  )
  expect((await runCli(['cpt', 'push'])).exitCode).toBe(0)
  addProduction(homeDir)

  const refused = await runCli(['cpt', 'rm', slug, '--env', 'production', '--yes'], {CI: '', GITHUB_ACTIONS: ''})

  expect(refused.exitCode).not.toBe(0)
  expect(output(refused)).toContain('--yes alone is not enough here')
  expect((await restGet(request, wp, `wp/v2/types/${slug}`)).ok()).toBe(true)
})
