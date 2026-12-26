import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, test, unwrap, type WpCredentials} from './helpers/environment.js'
import {setPluginActive} from './helpers/wp-admin.js'

const WPFORMS_SLUG = 'wpforms-lite'

function authHeader(wp: WpCredentials): string {
  return `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`
}

function writeForm(dir: string, basename: string, title: string): void {
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, `${basename}.json`), JSON.stringify({settings: {form_title: title}}))
}

// Push/pull rename local files to `<id>-<slug>.json`, same convention as form-format.ts.
function soleJsonFile(dir: string): string {
  const file = readdirSync(dir).find((name) => name.endsWith('.json'))
  if (!file) throw new Error(`No .json file found in ${dir}`)
  return file
}

// These tests share one site: what an earlier test removed or edited there leaves the resource
// drifted since its last push, which a fresh checkout's push refuses to overwrite. An empty
// push records a clean starting point.
test.beforeEach(async ({runCli}) => {
  await runCli(['form', 'push', '--overwrite'])
})

test('pushes a new form, renames the local file to <id>-<slug>, and it reads back identically', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const title = `E2E form round trip ${Date.now()}`
  const formsDir = join(projectDir, 'forms')
  writeForm(formsDir, 'draft', title)

  const result = await runCli(['form', 'push'])
  expect(result.exitCode, result.stderr).toBe(0)
  expect(result.stdout).toContain('All forms pushed')

  const id = Number(soleJsonFile(formsDir).split('-')[0])
  expect(Number.isInteger(id)).toBe(true)

  const response = await request.get(`${wp.url}/wp-json/loopress/v1/forms/${id}`, {
    headers: {Authorization: authHeader(wp)},
  })
  expect(response.ok()).toBe(true)
  const remote = (await response.json()) as {settings: {form_title: string}}
  expect(remote.settings.form_title).toBe(title)
})

// Same isolation guarantee as snippet-sync.spec.ts / acf-sync.spec.ts: one bad sidecar in a
// directory of otherwise-valid forms must not block the rest of the batch.
test('skips a form with a malformed sidecar instead of blocking the others', async ({projectDir, runCli}) => {
  const formsDir = join(projectDir, 'forms')
  mkdirSync(formsDir, {recursive: true})
  writeFileSync(join(formsDir, 'broken.json'), '{ this is not valid json !!')

  const title = `E2E form isolation ${Date.now()}`
  writeForm(formsDir, 'good', title)

  const result = await runCli(['form', 'push'])
  // The good form is still pushed, but the run ends non-zero naming what it left out.
  expect(result.exitCode, result.stderr).not.toBe(0)
  expect(unwrap(result.stderr)).toContain('Skipping')
  expect(unwrap(result.stderr)).toContain('1 file left out')
  expect(unwrap(result.stderr)).toContain('broken.json')

  const listResult = await runCli(['form', 'list'])
  expect(listResult.exitCode).toBe(0)
  expect(listResult.stdout).toContain(title)
})

// Regression coverage for the same class of bug fixed for pages (see page-sync.spec.ts):
// pushForm's PUT-then-404-fallback-POST must recreate the form, not fail, when the locally
// recorded id no longer exists on the site. A deletion made outside Loopress takes --overwrite.
test('recreates a form deleted on the site only with --overwrite, instead of failing to push', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const title = `E2E form stale id ${Date.now()}`
  const formsDir = join(projectDir, 'forms')
  writeForm(formsDir, 'stale', title)

  const first = await runCli(['form', 'push'])
  expect(first.exitCode, first.stderr).toBe(0)
  const id = Number(soleJsonFile(formsDir).split('-')[0])

  const deleteResponse = await request.delete(`${wp.url}/wp-json/loopress/v1/forms/${id}`, {
    headers: {Authorization: authHeader(wp)},
  })
  expect(deleteResponse.ok()).toBe(true)

  const refused = await runCli(['form', 'push'])
  expect(refused.exitCode, refused.stderr).not.toBe(0)
  expect(unwrap(refused.stderr)).toContain('(deleted on the site)')
  expect(Number(soleJsonFile(formsDir).split('-')[0])).toBe(id)

  const second = await runCli(['form', 'push', '--overwrite'])
  expect(second.exitCode, second.stderr).toBe(0)
  expect(second.stdout).toContain('All forms pushed')

  const newId = Number(soleJsonFile(formsDir).split('-')[0])
  expect(newId).not.toBe(id)

  const verifyResponse = await request.get(`${wp.url}/wp-json/loopress/v1/forms/${newId}`, {
    headers: {Authorization: authHeader(wp)},
  })
  expect(verifyResponse.ok()).toBe(true)
  const remote = (await verifyResponse.json()) as {settings: {form_title: string}}
  expect(remote.settings.form_title).toBe(title)
})

// Unlike snippets, forms have a real DELETE endpoint, so this is a full round trip rather than
// the "data accumulates forever" tradeoff noted in the README for snippets.
test('pull removes the local file for a form deleted on WordPress, and does not resurrect it on the next push', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const title = `E2E form delete ${Date.now()}`
  const formsDir = join(projectDir, 'forms')
  writeForm(formsDir, 'to-delete', title)

  await runCli(['form', 'push'])
  const file = soleJsonFile(formsDir)
  const id = Number(file.split('-')[0])

  const deleteResponse = await request.delete(`${wp.url}/wp-json/loopress/v1/forms/${id}`, {
    headers: {Authorization: authHeader(wp)},
  })
  expect(deleteResponse.ok()).toBe(true)

  const pullResult = await runCli(['form', 'pull'])
  expect(pullResult.exitCode, pullResult.stderr).toBe(0)
  expect(unwrap(pullResult.stderr)).toContain('Removed')
  expect(existsSync(join(formsDir, file))).toBe(false)

  // `form pull` repopulates the directory with every form currently on the (shared) site, not
  // just this test's own, so the meaningful assertion is that the deleted id specifically
  // never comes back, not that the directory or the next push is empty.
  const pushResult = await runCli(['form', 'push'])
  expect(pushResult.exitCode).toBe(0)
  expect(existsSync(join(formsDir, file))).toBe(false)

  const verifyResponse = await request.get(`${wp.url}/wp-json/loopress/v1/forms/${id}`, {
    headers: {Authorization: authHeader(wp)},
  })
  expect(verifyResponse.status()).toBe(404)
})

test('never touches a hand-created file with no numeric id prefix while cleaning up orphans', async ({projectDir, runCli}) => {
  const formsDir = join(projectDir, 'forms')
  mkdirSync(formsDir, {recursive: true})
  writeFileSync(join(formsDir, 'hand-written.json'), JSON.stringify({settings: {form_title: 'Not yet pushed'}}))

  const result = await runCli(['form', 'pull'])
  expect(result.exitCode).toBe(0)
  expect(existsSync(join(formsDir, 'hand-written.json'))).toBe(true)
})

// Same DiffCommand machinery as `snippet diff` (covered in diff.spec.ts), driven through the
// form provider and its `<id>-<slug>.json` file layout.
test('form diff reports no drift after a push + pull, then flags a local edit', async ({projectDir, runCli}) => {
  const formsDir = join(projectDir, 'forms')
  writeForm(formsDir, 'diff', `E2E form diff ${Date.now()}`)

  expect((await runCli(['form', 'push'])).exitCode).toBe(0)
  // Capture the pushed file's `<id>-<slug>.json` name now, while it is the only one; the pull
  // below repopulates the directory with every form on the shared instance.
  const fileName = soleJsonFile(formsDir)
  expect((await runCli(['form', 'pull'])).exitCode).toBe(0)

  const inSync = await runCli(['form', 'diff'])
  expect(inSync.exitCode, inSync.stdout + inSync.stderr).toBe(0)
  expect(inSync.stdout).toContain('Everything is in sync')

  const file = join(formsDir, fileName)
  const form = JSON.parse(readFileSync(file, 'utf8')) as {settings: {form_title: string}}
  form.settings.form_title = `${form.settings.form_title} (edited)`
  writeFileSync(file, JSON.stringify(form))

  const drifted = await runCli(['form', 'diff'])
  expect(drifted.exitCode).toBe(1)
  expect(drifted.stdout).toContain('Drift detected')
})

// WPForms renders field strings on the public form, so the plugin strips their active content,
// never silently: the push lists it and refuses, `--overwrite` accepts it, and the stripped form
// then reads as in sync (diff compares the file as the site would store it).
test('refuses to strip active content silently, pushes it stripped with --overwrite', async ({projectDir, request, runCli, wp}) => {
  const formsDir = join(projectDir, 'forms')
  mkdirSync(formsDir, {recursive: true})
  const title = `E2E form active content ${Date.now()}`
  const code = '<style>.e2e{color:red}</style><p>Hello</p>'
  writeFileSync(join(formsDir, 'active.json'), JSON.stringify({fields: {1: {code, id: '1', type: 'html'}}, settings: {form_title: title}}))

  const refused = await runCli(['form', 'push'])
  expect(refused.exitCode).not.toBe(0)
  expect(refused.stdout + refused.stderr).toContain('fields.1.code: <style>.e2e{color:red}</style>')
  expect(existsSync(join(formsDir, 'active.json'))).toBe(true)

  const pushed = await runCli(['form', 'push', '--overwrite'])
  expect(pushed.exitCode, pushed.stderr).toBe(0)
  const fileName = soleJsonFile(formsDir)
  const id = Number(fileName.split('-')[0])
  const auth = {Authorization: authHeader(wp)}
  const remote = (await (await request.get(`${wp.url}/wp-json/loopress/v1/forms/${id}`, {headers: auth})).json()) as {fields: Record<string, {code: string}>}
  expect(remote.fields['1'].code).toBe('<p>Hello</p>')

  // The plugin refuses too, whatever client sends it.
  const direct = await request.put(`${wp.url}/wp-json/loopress/v1/forms/${id}`, {data: {fields: {1: {code, id: '1', type: 'html'}}, settings: {form_title: title}}, headers: auth})
  expect(direct.status()).toBe(422)

  // The site's copy, with the active content back in the file: compared as the site would store
  // it, so no drift.
  expect((await runCli(['form', 'pull'])).exitCode).toBe(0)
  const file = join(formsDir, fileName)
  const pulled = JSON.parse(readFileSync(file, 'utf8')) as {fields: Record<string, {code: string}>}
  pulled.fields['1'] = {...pulled.fields['1'], code}
  writeFileSync(file, JSON.stringify(pulled))
  expect((await runCli(['form', 'diff'])).stderr).toContain('A push would strip active content')
  const {stdout} = await runCli(['form', 'diff', '--json'])
  const {resources} = JSON.parse(stdout) as {resources: Record<string, {changed: Array<{id: string}>}>}
  expect(Object.values(resources).flatMap(({changed}) => changed.map((change) => change.id))).not.toContain(String(id))
})

// FormService::requireActiveProvider() only has one real provider today (WPForms), so "multiple
// active at once" isn't reachable. "Zero active" is the one reachable failure mode, mirrors acf-sync.spec.ts's "ACF plugin inactive" block.
test.describe('no active form plugin', () => {
  test.beforeAll(async ({requestUtils}) => {
    await setPluginActive(requestUtils, WPFORMS_SLUG, false)
  })

  test.afterAll(async ({requestUtils}) => {
    await setPluginActive(requestUtils, WPFORMS_SLUG, true)
  })

  test('form list fails with a clear "no supported form plugin is active" error', async ({runCli}) => {
    const result = await runCli(['form', 'list'])

    expect(result.exitCode).not.toBe(0)
    expect(unwrap(result.stderr)).toContain('no supported form plugin is active')
  })

  // Regression coverage: FormController checks
  // isActive() up front on every route, so this must never fall through to a generic 500.
  test('the underlying REST response is a 409, not a 500', async ({request, wp}) => {
    const response = await request.get(`${wp.url}/wp-json/loopress/v1/forms`, {
      headers: {Authorization: authHeader(wp)},
    })

    expect(response.status()).toBe(409)
  })
})

// A create on a site whose ids differ from the repo's: the id the site hands out can be the one
// another local file claims. That file must not be taken for the form just created (data loss).
test('two forms whose ids differ from the site both survive a push and a push --overwrite', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const formsDir = join(projectDir, 'forms')
  // WordPress may skip ids between two creates: two probes give the step, hence the next id.
  const createProbe = async (): Promise<number> => {
    const probe = await request.post(`${wp.url}/wp-json/loopress/v1/forms`, {
      data: {settings: {form_title: `E2E form probe ${Date.now()}`}},
      headers: {Authorization: authHeader(wp)},
    })
    expect(probe.ok()).toBe(true)
    return ((await probe.json()) as {id: number}).id
  }

  const firstProbe = await createProbe()
  const secondProbe = await createProbe()
  const nextId = secondProbe + (secondProbe - firstProbe)

  const stamp = Date.now()
  const french = `E2E formulaire ${stamp}`
  const english = `E2E enquiry ${stamp}`
  mkdirSync(formsDir, {recursive: true})
  // The first file is created (its id is unknown here) and most likely gets nextId,
  // which the second file claims.
  writeFileSync(join(formsDir, '1-a.json'), JSON.stringify({id: 987654, settings: {form_title: french}}))
  writeFileSync(join(formsDir, '2-b.json'), JSON.stringify({id: nextId, settings: {form_title: english}}))

  const check = async (): Promise<void> => {
    const files = readdirSync(formsDir).filter((name) => name.endsWith('.json'))
    expect(files).toHaveLength(2)
    const ids = files.map((name) => (JSON.parse(readFileSync(join(formsDir, name), 'utf8')) as {id: number}).id)
    expect(new Set(ids).size).toBe(2)
    const titles: string[] = []
    for (const id of ids) {
      const response = await request.get(`${wp.url}/wp-json/loopress/v1/forms/${id}`, {headers: {Authorization: authHeader(wp)}})
      expect(response.ok()).toBe(true)
      titles.push(((await response.json()) as {settings: {form_title: string}}).settings.form_title)
    }

    expect([...titles].sort((a, b) => a.localeCompare(b))).toEqual([english, french].sort((a, b) => a.localeCompare(b)))
  }

  const first = await runCli(['form', 'push'])
  expect(first.exitCode, first.stderr).toBe(0)
  await check()

  const second = await runCli(['form', 'push', '--overwrite', '--yes'])
  expect(second.exitCode, second.stderr).toBe(0)
  await check()
})

test('refuses two files with the same id before writing anything', async ({projectDir, runCli}) => {
  const formsDir = join(projectDir, 'forms')
  mkdirSync(formsDir, {recursive: true})
  writeFileSync(join(formsDir, 'a.json'), JSON.stringify({id: 4242, settings: {form_title: 'E2E dup A'}}))
  writeFileSync(join(formsDir, 'b.json'), JSON.stringify({id: 4242, settings: {form_title: 'E2E dup B'}}))

  const result = await runCli(['form', 'push'])
  expect(result.exitCode).not.toBe(0)
  expect(unwrap(result.stderr)).toContain('same id 4242')
  expect(readdirSync(formsDir).sort((a, b) => a.localeCompare(b))).toEqual(['a.json', 'b.json'])
})
