import type {APIRequestContext} from '@playwright/test'

import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import {expect, output, test, unwrap, type WpCredentials} from './helpers/environment.js'
import {restDelete, restGet, restPost, restPut, uniqueSlug} from './helpers/rest.js'
import {findAcfFieldGroupRow, setPluginActive, trashAcfFieldGroup} from './helpers/wp-admin.js'

const SCF = 'secure-custom-fields/secure-custom-fields'

function writeFieldGroup(dir: string, key: string, title: string): void {
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${key}.json`),
    JSON.stringify({
      active: true,
      fields: [],
      key,
      location: [[{operator: '==', param: 'post_type', value: 'post'}]],
      title,
    }),
  )
}

// The tests share one site: a field group a previous test trashed or edited there leaves ACF
// drifted since its last push, which a fresh checkout's push now refuses to overwrite. An empty
// push (nothing to change, so never refused) records a clean starting point. Ignored when ACF is
// inactive.
test.beforeEach(async ({runCli}) => {
  await runCli(['acf', 'push'])
})

test('pushes a new field group and it appears correctly in the ACF admin list', async ({page, projectDir, runCli, wp}) => {
  const title = `E2E field group ${Date.now()}`
  writeFieldGroup(join(projectDir, 'acf', 'field-groups'), `group_e2e_${Date.now()}`, title)

  const result = await runCli(['acf', 'push'])

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain('All ACF objects pushed')

  const row = await findAcfFieldGroupRow(page, wp, title)
  await expect(row).toBeVisible()
})

// Regression coverage, mirrors the same guarantee snippet push has (loadSnippets()): one bad
// file in a directory of otherwise-valid objects must not block the rest of the batch. Covers
// both a syntactically broken sidecar and one that parses but is missing the required "key" a
// single test, matching how these two failure modes were actually found together during manual
// QA of this feature.
test('skips field groups with a malformed or missing-key sidecar instead of blocking the others', async ({
  page,
  projectDir,
  runCli,
  wp,
}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'corrupted.json'), '{ "key": "group_broken", "title": "Broken" ,,, }')
  writeFileSync(join(dir, 'no-key.json'), JSON.stringify({title: 'Missing key entirely'}))

  const title = `E2E isolation ${Date.now()}`
  writeFieldGroup(dir, `group_e2e_isolation_${Date.now()}`, title)

  const result = await runCli(['acf', 'push'])

  // The good group is still pushed, but the run ends non-zero naming what it left out.
  expect(result.exitCode).not.toBe(0)
  expect(unwrap(result.stderr)).toContain('Skipping')
  expect(unwrap(result.stderr)).toContain('2 files left out')
  expect(unwrap(result.stderr)).toContain('corrupted.json')
  expect(unwrap(result.stderr)).toContain('no-key.json')

  const row = await findAcfFieldGroupRow(page, wp, title)
  await expect(row).toBeVisible()
})

// ACF stops on a PHP error for these files: the whole pull, diff or push failed with a 500, and the
// post type would have stopped every page of the site once saved.
test('names the files ACF cannot read, and pushes, pulls and compares the others', async ({projectDir, request, runCli, wp}) => {
  const groups = join(projectDir, 'acf', 'field-groups')
  const suffix = Date.now()
  const broken = `group_e2e_shape_${suffix}`
  const good = `group_e2e_shape_ok_${suffix}`
  writeFieldGroup(groups, broken, 'E2E shape')
  expect((await runCli(['acf', 'push'])).exitCode).toBe(0)

  writeFieldGroup(groups, good, 'E2E shape ok')
  writeFileSync(join(groups, `${broken}.json`), JSON.stringify({fields: ['x'], key: broken, title: 'E2E shape'}))
  const types = join(projectDir, 'acf', 'post-types')
  mkdirSync(types, {recursive: true})
  const postType = `post_type_e2e_shape_${suffix}`
  writeFileSync(join(types, `${postType}.json`), JSON.stringify({key: postType, labels: null, post_type: 'e2e_shape', title: 'E2E shape'}))

  const diff = await runCli(['acf', 'diff'])
  expect(output(diff)).toContain(broken)
  expect(output(diff)).not.toContain('500')

  const push = await runCli(['acf', 'push'])
  expect(push.exitCode).not.toBe(0)
  expect(output(push)).toContain('"fields[0]" must be an object.')
  expect(output(push)).not.toContain('500')
  expect(output(push)).toContain('"labels" must be an object.')
  expect(await (await restGet(request, wp, `loopress/v1/acf/field-groups/${good}`)).json()).toMatchObject({title: 'E2E shape ok'})
  expect((await request.get(wp.url)).status()).toBe(200)

  rmSync(join(types, `${postType}.json`))
  const pull = await runCli(['acf', 'pull', '--overwrite'])
  expect(pull.exitCode, output(pull)).toBe(0)
  expect(JSON.parse(readFileSync(join(groups, `${broken}.json`), 'utf8'))).toMatchObject({fields: [], key: broken})
})

test('removes local files for a field group deleted on WordPress, and does not resurrect it on the next push', async ({
  page,
  projectDir,
  runCli,
  wp,
}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  const key = `group_e2e_delete_${Date.now()}`
  const title = `E2E delete ${Date.now()}`
  writeFieldGroup(dir, key, title)

  await runCli(['acf', 'push'])
  await expect(await findAcfFieldGroupRow(page, wp, title)).toBeVisible()

  // Trashed from the native ACF admin, not through Loopress's own endpoints: this is the path
  // that actually broke for Code Snippets (BUG-12, get_snippets() didn't filter trashed rows).
  // ACF's own acf_get_internal_post_type_posts() was confirmed by hand to exclude trashed posts
  // correctly, but that's exactly the kind of native-WordPress-behavior assumption worth
  // pinning down with a real test rather than trusting it stays true.
  await trashAcfFieldGroup(page, wp, title)

  const pullResult = await runCli(['acf', 'pull'])
  expect(pullResult.exitCode).toBe(0)
  expect(unwrap(pullResult.stderr)).toContain('Removed')
  expect(existsSync(join(dir, `${key}.json`))).toBe(false)

  const pushResult = await runCli(['acf', 'push'])
  expect(pushResult.exitCode).toBe(0)

  await page.goto(`${wp.url}/wp-admin/edit.php?post_type=acf-field-group`)
  await expect(page.getByRole('link', {exact: true, name: title})).toHaveCount(0)
})

// Post types (and taxonomies) are the one ACF object type that has an effect beyond ACF's own
// storage: pushing one should make WordPress itself treat it as a real, queryable post type.
// Asserting against wp/v2/types (the same source of truth WordPress core uses) catches a push
// that "succeeds" but only writes ACF's internal config without actually re-registering
// anything, which the CLI's own stdout can't distinguish from a real registration.
test('pushes a post type and it becomes a real, registered WordPress post type', async ({projectDir, request, runCli, wp}) => {
  const slug = `e2e_pt_${Date.now().toString(36)}`
  const dir = join(projectDir, 'acf', 'post-types')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `e2e_test_${slug}.json`),
    JSON.stringify({
      active: true,
      key: `e2e_test_${slug}`,
      labels: {name: 'E2E Widgets', singular_name: 'E2E Widget'},
      post_type: slug,
      public: true,
      show_in_rest: true,
      title: 'E2E Widgets',
    }),
  )

  const result = await runCli(['acf', 'push', '--type', 'post-types'])
  expect(result.exitCode).toBe(0)

  const typeResponse = await request.get(`${wp.url}/wp-json/wp/v2/types/${slug}`, {
    headers: {Authorization: `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`},
  })
  expect(typeResponse.ok()).toBe(true)
  const type = (await typeResponse.json()) as {slug: string}
  expect(type.slug).toBe(slug)
})

// The CI/dev WordPress instance runs ACF Free (no license for PRO), so options pages are the
// one object type that can never actually be created there. The interesting behavior is
// exactly that failure being loud and specific instead of the silent no-op
// acf_import_internal_post_type() produces on its own (see AcfService::requireRegisteredType()).
test('push fails clearly for an options page on ACF Free instead of silently no-oping', async ({projectDir, runCli}) => {
  const dir = join(projectDir, 'acf', 'options-pages')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, 'ui_options_page_e2e.json'),
    JSON.stringify({key: 'ui_options_page_e2e', menu_slug: 'e2e-options', title: 'E2E Options'}),
  )

  // --overwrite: the outside-edit check would otherwise try to read the options pages first,
  // which fails on ACF Free for the same reason, and it is the push's own error under test.
  const result = await runCli(['acf', 'push', '--type', 'options-pages', '--overwrite'])

  expect(result.exitCode).not.toBe(0)
  expect(unwrap(result.stderr)).toContain('make sure it was added with acf_add_options_page()')
})

// `snippet diff` is covered in diff.spec.ts; this exercises the same DiffCommand machinery
// through the ACF provider, which reads a different REST shape (field groups, not snippets).
test('acf diff reports no drift after a push + pull, then flags a local edit', async ({projectDir, runCli}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  const key = `group_e2e_diff_${Date.now()}`
  writeFieldGroup(dir, key, `E2E acf diff ${Date.now()}`)

  expect((await runCli(['acf', 'push'])).exitCode).toBe(0)
  // Pull everything the shared instance has, so the baseline is genuinely in sync.
  expect((await runCli(['acf', 'pull'])).exitCode).toBe(0)

  const inSync = await runCli(['acf', 'diff'])
  expect(inSync.exitCode, inSync.stdout + inSync.stderr).toBe(0)
  expect(inSync.stdout).toContain('Everything is in sync')

  const file = join(dir, `${key}.json`)
  const group = JSON.parse(readFileSync(file, 'utf8')) as {title: string}
  writeFileSync(file, JSON.stringify({...group, title: `${group.title} (edited)`}))

  const drifted = await runCli(['acf', 'diff'])
  expect(drifted.exitCode).toBe(1)
  expect(drifted.stdout).toContain('Drift detected')
})

// The pull records what it wrote as the push guard's baseline: a push right after a pull, with
// a local edit and no change on the site, must not read as an edit made outside Loopress.
test('a push right after a pull raises no outside-edits warning', async ({projectDir, runCli}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  const key = `group_e2e_baseline_${Date.now()}`
  writeFieldGroup(dir, key, `E2E acf baseline ${Date.now()}`)

  expect((await runCli(['acf', 'push'])).exitCode).toBe(0)
  expect((await runCli(['acf', 'pull'])).exitCode).toBe(0)

  const file = join(dir, `${key}.json`)
  const group = JSON.parse(readFileSync(file, 'utf8')) as {title: string}
  writeFileSync(file, JSON.stringify({...group, title: `${group.title} (edited)`}))

  const pushed = await runCli(['acf', 'push'])
  expect(pushed.exitCode, pushed.stdout + pushed.stderr).toBe(0)
  expect(unwrap(pushed.stdout + pushed.stderr)).not.toContain('outside Loopress')
})

// No pull in between: a hand- or agent-written file holds none of the defaults ACF stores
// (`wrapper`, `aria-label`, a checkbox's `custom_choice_button_text`...), and the site's copy
// of it must still read as in sync.
test('a hand-written field group reads as in sync right after its push', async ({projectDir, runCli}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  const key = `group_e2e_written_${Date.now()}`
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${key}.json`),
    JSON.stringify({
      fields: [
        {key: `field_${key}_price`, label: 'Price', name: 'price', required: true, type: 'number'},
        {choices: {gluten: 'Gluten', milk: 'Milk'}, key: `field_${key}_allergens`, label: 'Allergens', name: 'allergens', type: 'checkbox'},
      ],
      key,
      location: [[{operator: '==', param: 'post_type', value: 'post'}]],
      title: `E2E written ${Date.now()}`,
    }),
  )
  expect((await runCli(['acf', 'push'])).exitCode).toBe(0)

  // The shared instance holds other specs' groups too: only this one's status matters.
  const result = await runCli(['diff', '--only', 'acf', '--json'])
  const report = JSON.parse(result.stdout) as {resources: {acf: {changed: Array<{id: string; patch: string}>; error?: string}}}
  const change = report.resources.acf.changed.find((item) => item.id === `field-groups/${key}`)

  // An empty `changed` proves nothing if the comparison itself failed.
  expect(report.resources.acf.error).toBeUndefined()
  expect(change?.patch).toBeUndefined()
})

test.describe('ACF plugin inactive', () => {
  test.beforeAll(async ({requestUtils}) => {
    await setPluginActive(requestUtils, 'advanced-custom-fields', false)
  })

  test.afterAll(async ({requestUtils}) => {
    await setPluginActive(requestUtils, 'advanced-custom-fields', true)
  })

  test('acf list fails with a clear "ACF is not active" error instead of a 404 or a fatal', async ({runCli}) => {
    const result = await runCli(['acf', 'list'])

    expect(result.exitCode).not.toBe(0)
    expect(unwrap(result.stderr)).toContain('ACF is not active')
  })
})

// One label changed on the site is a one-line change in the file, not ACF's full export of every field.
test('a pull brings only what changed on the site into a hand-written field group', async ({projectDir, request, runCli, wp}) => {
  const key = `group_e2e_form_${Date.now()}`
  const dir = join(projectDir, 'acf', 'field-groups')
  const file = join(dir, `${key}.json`)
  const group = (label: string) => ({
    key,
    title: 'E2E file form',
    fields: [
      {key: `field_${key}_a`, label, name: 'a', type: 'number', wrapper: {width: '25'}},
      {key: `field_${key}_b`, label: 'B', name: 'b', type: 'text'},
    ],
    location: [[{param: 'post_type', operator: '==', value: 'post'}]],
  })
  mkdirSync(dir, {recursive: true})
  writeFileSync(file, JSON.stringify(group('Before'), null, 2) + '\n')
  expect((await runCli(['acf', 'push'])).exitCode).toBe(0)

  const remote = (await (await restGet(request, wp, 'loopress/v1/acf/field-groups')).json()) as Array<{fields: Array<{label: string}>; key: string}>
  const onSite = remote.find((item) => item.key === key)!
  onSite.fields[0]!.label = 'After'
  const edited = await restPost(request, wp, 'loopress/v1/acf/field-groups', onSite)
  expect(edited.ok(), await edited.text()).toBe(true)

  const pull = await runCli(['acf', 'pull', '--overwrite'])
  expect(pull.exitCode, output(pull)).toBe(0)
  expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(group('After'), null, 2) + '\n')
  const diff = await runCli(['acf', 'diff'])
  expect(diff.exitCode, output(diff)).toBe(0)
})

// The CI deploy: a machine with no pull or push of its own (a fresh checkout) learns of a change
// made on the site since the last push from the site's push log, at resource level.
test('refuses to overwrite a field group edited on the site since the last push, from a fresh checkout', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  const key = `group_e2e_outside_${Date.now()}`
  writeFieldGroup(dir, key, 'Pushed from the first checkout')
  const first = await runCli(['acf', 'push'])
  expect(first.exitCode, output(first)).toBe(0)

  // The wp-admin edit.
  const edited = await restPost(request, wp, 'loopress/v1/acf/field-groups', {
    active: true,
    fields: [],
    key,
    location: [[{operator: '==', param: 'post_type', value: 'post'}]],
    title: 'Edited in wp-admin',
  })
  expect(edited.ok()).toBe(true)

  // A fresh checkout: no local state. The site's own snapshot of the earlier push is the baseline.
  rmSync(join(projectDir, '.loopress'), {force: true, recursive: true})
  writeFieldGroup(dir, key, 'Pushed from CI')

  const refused = await runCli(['acf', 'push'])
  expect(refused.exitCode).not.toBe(0)
  expect(unwrap(output(refused))).toMatch(/changed on/i)
  expect(unwrap(output(refused))).toContain('--overwrite')

  const forced = await runCli(['acf', 'push', '--overwrite'])
  expect(forced.exitCode, output(forced)).toBe(0)
})

// A site Loopress never pushed to has nothing to overwrite: the check passes from a fresh checkout.
test('pushes from a fresh checkout to a site never pushed to', async ({projectDir, runCli}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  rmSync(join(projectDir, '.loopress'), {force: true, recursive: true})
  writeFieldGroup(dir, `group_e2e_fresh_${Date.now()}`, 'First push from CI')

  const result = await runCli(['acf', 'push'])
  expect(result.exitCode, output(result)).toBe(0)
})

type AcfField = {display?: string; instructions?: string; key: string; sub_fields?: AcfField[]; type: string}

// What the site stores, read through the plugin's export (the one `lps acf pull` writes).
async function readFieldGroup(request: APIRequestContext, wp: WpCredentials, key: string): Promise<AcfField[]> {
  const response = await restGet(request, wp, `loopress/v1/acf/field-groups/${key}`)
  expect(response.ok()).toBe(true)
  return ((await response.json()) as {fields: AcfField[]}).fields
}

function fieldsIn(file: string): AcfField[] {
  return (JSON.parse(readFileSync(file, 'utf8')) as {fields: AcfField[]}).fields
}

// ACF unslashes what it saves: a push must not cost a level of backslashes, and a pull then a
// push must leave a validation pattern as it was.
test('keeps backslashes through a push, a pull and a push', async ({projectDir, request, runCli, wp}) => {
  const dir = join(projectDir, 'acf', 'field-groups')
  const key = `group_e2e_slash_${Date.now()}`
  const instructions = String.raw`C:\Users\x ^\d+$`
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${key}.json`),
    JSON.stringify({
      fields: [{instructions, key: `field_${key}_code`, label: 'Code', name: 'code', type: 'text'}],
      key,
      location: [[{operator: '==', param: 'post_type', value: 'post'}]],
      title: `E2E slash ${Date.now()}`,
    }),
  )

  expect((await runCli(['acf', 'push'])).exitCode).toBe(0)
  expect((await readFieldGroup(request, wp, key))[0].instructions).toBe(instructions)

  expect((await runCli(['acf', 'pull'])).exitCode).toBe(0)
  expect(fieldsIn(join(dir, `${key}.json`))[0].instructions).toBe(instructions)
  const pushed = await runCli(['acf', 'push'])
  expect(pushed.exitCode, output(pushed)).toBe(0)
  expect((await readFieldGroup(request, wp, key))[0].instructions).toBe(instructions)
})

// The clone and repeater field types need ACF Pro or Secure Custom Fields, its free fork.
test.describe('Secure Custom Fields instead of ACF', () => {
  test.beforeAll(async ({requestUtils}) => {
    await setPluginActive(requestUtils, 'advanced-custom-fields', false)
    const plugins = await requestUtils.rest<Array<{plugin: string}>>({path: '/wp/v2/plugins'})
    await (plugins.some(({plugin}) => plugin === SCF)
      ? requestUtils.rest({data: {status: 'active'}, method: 'PUT', path: `/wp/v2/plugins/${SCF}`})
      : requestUtils.rest({data: {slug: 'secure-custom-fields', status: 'active'}, method: 'POST', path: '/wp/v2/plugins'}))
  })

  test.afterAll(async ({requestUtils}) => {
    // A failed install leaves no SCF to deactivate: that error must not leave ACF inactive.
    try {
      await requestUtils.rest({data: {status: 'inactive'}, method: 'PUT', path: `/wp/v2/plugins/${SCF}`})
    } finally {
      await setPluginActive(requestUtils, 'advanced-custom-fields', true)
    }
  })

  // With ACF Pro or SCF, ACF's clone filter replaces a seamless clone with copies of the fields it
  // clones, and gives a `group` clone their `sub_fields`: the pull must hold the clones as stored,
  // or the push of that pull deletes them. ACF free has neither the clone nor the repeater type.
  test('a pulled clone field survives the push of that pull', async ({projectDir, request, runCli, wp}) => {
    const dir = join(projectDir, 'acf', 'field-groups')
    const stamp = Date.now()
    const source = `group_e2e_clone_src_${stamp}`
    const key = `group_e2e_clone_${stamp}`
    const location = [[{operator: '==', param: 'post_type', value: 'post'}]]
    mkdirSync(dir, {recursive: true})
    writeFileSync(
      join(dir, `${source}.json`),
      JSON.stringify({
        fields: [{key: `field_${source}_name`, label: 'Name', name: 'name', type: 'text'}],
        key: source,
        location,
        title: `E2E clone source ${stamp}`,
      }),
    )
    writeFileSync(
      join(dir, `${key}.json`),
      JSON.stringify({
        fields: [
          {clone: [source], display: 'seamless', key: `field_${key}_seamless`, label: 'Seamless', name: 'seamless', type: 'clone'},
          {
            key: `field_${key}_rows`,
            label: 'Rows',
            name: 'rows',
            sub_fields: [
              {clone: [`field_${source}_name`], display: 'group', key: `field_${key}_grouped`, label: 'Grouped', name: 'grouped', type: 'clone'},
            ],
            type: 'repeater',
          },
        ],
        key,
        location,
        title: `E2E clone ${stamp}`,
      }),
    )

    expect((await runCli(['acf', 'push'])).exitCode).toBe(0)
    const before = await readFieldGroup(request, wp, key)

    expect((await runCli(['acf', 'pull'])).exitCode).toBe(0)
    const [seamless, rows] = fieldsIn(join(dir, `${key}.json`))
    expect(seamless).toMatchObject({key: `field_${key}_seamless`, type: 'clone'})
    expect(rows.sub_fields).toEqual([expect.objectContaining({key: `field_${key}_grouped`, type: 'clone'})])
    expect(rows.sub_fields?.[0].sub_fields).toBeUndefined()

    const pushed = await runCli(['acf', 'push'])
    expect(pushed.exitCode, output(pushed)).toBe(0)
    expect(await readFieldGroup(request, wp, key)).toEqual(before)
  })

  // SCF stores `allow_in_bindings: false` on a field that does not say. A group written without
  // the key must read as in sync, and push, pull, push must pass without --overwrite.
  test('a field group without allow_in_bindings is in sync, and pull then push passes', async ({projectDir, runCli}) => {
    const dir = join(projectDir, 'acf', 'field-groups')
    const key = `group_e2e_bindings_${Date.now()}`
    mkdirSync(dir, {recursive: true})
    writeFileSync(
      join(dir, `${key}.json`),
      JSON.stringify({
        fields: [
          {
            key: `field_${key}_rp`,
            label: 'Rows',
            name: 'rows',
            sub_fields: [{key: `field_${key}_rp_a`, label: 'A', name: 'a', type: 'text'}],
            type: 'repeater',
          },
        ],
        key,
        location: [[{operator: '==', param: 'post_type', value: 'post'}]],
        title: 'E2E bindings',
      }),
    )

    // Twice: the second push is what makes SCF store the default on every field, sub fields included.
    expect((await runCli(['acf', 'push'])).exitCode).toBe(0)
    expect((await runCli(['acf', 'push'])).exitCode).toBe(0)
    // The shared instance holds other specs' groups too: only this one's status matters.
    const diff = await runCli(['diff', '--only', 'acf', '--json'])
    const report = JSON.parse(diff.stdout) as {resources: {acf: {changed: Array<{id: string}>; error?: string}}}
    expect(report.resources.acf.error).toBeUndefined()
    expect(report.resources.acf.changed.find((item) => item.id === `field-groups/${key}`)).toBeUndefined()
    expect((await runCli(['acf', 'pull'])).exitCode).toBe(0)
    const pushed = await runCli(['acf', 'push'])
    expect(pushed.exitCode, output(pushed)).toBe(0)
  })
})

test('a field group edited on the site while the push runs is not overwritten, the others are pushed', async ({projectDir, request, runCli, wp}) => {
  const stamp = uniqueSlug('')
  const dir = join(projectDir, 'acf', 'field-groups')
  const first = `group_e2e_race_a_${stamp}`
  const second = `group_e2e_race_b_${stamp}`
  for (const key of [first, second]) writeFieldGroup(dir, key, 'v1')
  const seed = await runCli(['acf', 'push'])
  expect(seed.exitCode, output(seed)).toBe(0)

  // Somebody saves the second group at the very moment the push writes the first one: a filter on
  // that request makes the edit, so the test depends on no delay.
  const hook = `e2e-acf-race-${stamp}`
  const added = await restPut(request, wp, 'loopress/v1/hook-files', {
    content: [
      '<?php',
      '',
      'declare(strict_types=1);',
      '',
      'use Loopress\\Hooks\\Attribute\\Filter;',
      '',
      `final class E2eAcfRace${stamp}`,
      '{',
      "    #[Filter('rest_pre_dispatch', acceptedArgs: 3)]",
      '    public function edit(mixed $result, \\WP_REST_Server $server, \\WP_REST_Request $request): mixed',
      '    {',
      `        if ($request->get_method() === 'POST' && $request->get_route() === '/loopress/v1/acf/field-groups' && $request->get_param('key') === '${first}') {`,
      `            $group = acf_get_field_group('${second}');`,
      "            $group['title'] = 'edited in wp-admin';",
      '            acf_update_field_group($group);',
      '        }',
      '',
      '        return $result;',
      '    }',
      '}',
      '',
    ].join('\n'),
    filename: hook,
  })
  expect(added.ok(), await added.text()).toBe(true)

  try {
    for (const key of [first, second]) writeFieldGroup(dir, key, 'v2')
    const push = await runCli(['acf', 'push'])

    const titleOf = async (key: string) => ((await (await restGet(request, wp, `loopress/v1/acf/field-groups/${key}`)).json()) as {title: string}).title
    expect(await titleOf(first)).toBe('v2')
    expect(await titleOf(second)).toBe('edited in wp-admin')
    expect(push.exitCode, output(push)).not.toBe(0)
    expect(unwrap(output(push))).toContain(`"${second}" changed on`)
  } finally {
    await restDelete(request, wp, `loopress/v1/hook-files?filename=${hook}`)
  }
})
