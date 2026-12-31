import type {APIRequestContext} from '@playwright/test'

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

import type {CliResult, WpCredentials} from './helpers/environment.js'

import {expect, output, test, unwrap} from './helpers/environment.js'

function authHeader(wp: WpCredentials): string {
  return `Basic ${Buffer.from(`${wp.username}:${wp.appPassword}`).toString('base64')}`
}

// Core's block themes register no menu location: a hook does, on whatever theme is active.
const LOCATION = 'e2e-location'
const LOCATION_HOOK = 'menu-location'

async function registerLocation(projectDir: string, runCli: (args: string[]) => Promise<CliResult>): Promise<void> {
  const hooksDir = join(projectDir, 'hooks')
  mkdirSync(hooksDir, {recursive: true})
  writeFileSync(
    join(hooksDir, `${LOCATION_HOOK}.php`),
    [
      '<?php',
      '',
      'declare(strict_types=1);',
      '',
      'use Loopress\\Hooks\\Attribute\\Action;',
      '',
      'final class E2eMenuLocation',
      '{',
      "    #[Action('after_setup_theme')]",
      '    public function register(): void',
      '    {',
      `        register_nav_menu('${LOCATION}', 'E2E location');`,
      '    }',
      '}',
      '',
    ].join('\n'),
  )
  const push = await runCli(['hook', 'push'])
  expect(push.exitCode, output(push)).toBe(0)
}

async function createPage(request: APIRequestContext, wp: WpCredentials, slug: string, title: string): Promise<number> {
  const response = await request.post(`${wp.url}/wp-json/wp/v2/pages`, {
    data: {slug, status: 'publish', title},
    headers: {Authorization: authHeader(wp)},
  })
  expect(response.ok()).toBe(true)
  const page = (await response.json()) as {id: number}
  return page.id
}

// wp/v2/menus and wp/v2/menu-items are WordPress core's own REST endpoints (since 5.9), not
// anything Loopress adds: used here specifically to verify the created menu's real state
// independently of the Loopress REST layer under test, the same reasoning acf-sync.spec.ts's
// wp/v2/types check uses.
async function findMenuTermId(request: APIRequestContext, wp: WpCredentials, slug: string): Promise<number> {
  const response = await request.get(`${wp.url}/wp-json/wp/v2/menus?slug=${slug}`, {
    headers: {Authorization: authHeader(wp)},
  })
  expect(response.ok()).toBe(true)
  const menus = (await response.json()) as Array<{id: number; slug: string}>
  const found = menus.find((candidate) => candidate.slug === slug)
  expect(found, `expected a wp/v2/menus entry for slug "${slug}"`).toBeTruthy()
  return found!.id
}

type WpMenuItem = {id: number; object_id: number; parent: number}

async function fetchMenuItems(request: APIRequestContext, wp: WpCredentials, menuTermId: number): Promise<WpMenuItem[]> {
  const response = await request.get(`${wp.url}/wp-json/wp/v2/menu-items?menus=${menuTermId}&per_page=100`, {
    headers: {Authorization: authHeader(wp)},
  })
  expect(response.ok()).toBe(true)
  return response.json()
}

function menuFile(slug: string, name: string, items: unknown[]): string {
  return JSON.stringify({items, name, slug})
}

// These tests share one site: what an earlier test removed or edited there leaves the resource
// drifted since its last push, which a fresh checkout's push refuses to overwrite. An empty
// push records a clean starting point.
test.beforeEach(async ({runCli}) => {
  await runCli(['menu', 'push', '--overwrite'])
})

// The location is unassigned while the hook still registers it: the site refuses to afterwards, and
// a retry on the same site would find the old menu there.
test.afterEach(async ({projectDir, request, runCli, wp}) => {
  if (!existsSync(join(projectDir, 'hooks'))) return
  await request.put(`${wp.url}/wp-json/loopress/v1/menu-locations`, {data: {[LOCATION]: null}, headers: {Authorization: authHeader(wp)}})
  await runCli(['hook', 'rm', LOCATION_HOOK, '--yes'])
})

test('pushes a menu whose items resolve to the real object ids on this environment, verified via the native wp/v2/menu-items endpoint', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = `e2e-menu-${Date.now()}`
  const aboutSlug = `e2e-about-${Date.now()}`
  const contactSlug = `e2e-contact-${Date.now()}`
  const aboutId = await createPage(request, wp, aboutSlug, 'About')
  const contactId = await createPage(request, wp, contactSlug, 'Contact')

  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${slug}.json`),
    menuFile(slug, 'E2E Menu', [
      {
        children: [
          {
            children: [],
            classes: [],
            description: '',
            object: 'page',
            objectSlug: contactSlug,
            target: '',
            title: '',
            type: 'post_type',
            url: null,
            xfn: '',
          },
        ],
        classes: [],
        description: '',
        object: 'page',
        objectSlug: aboutSlug,
        target: '',
        title: '',
        type: 'post_type',
        url: null,
        xfn: '',
      },
    ]),
  )

  const pushResult = await runCli(['menu', 'push'])
  expect(pushResult.exitCode, pushResult.stdout + pushResult.stderr).toBe(0)

  const termId = await findMenuTermId(request, wp, slug)
  const items = await fetchMenuItems(request, wp, termId)
  expect(items).toHaveLength(2)

  const aboutItem = items.find((item) => item.object_id === aboutId)
  const contactItem = items.find((item) => item.object_id === contactId)
  expect(aboutItem, 'the about item must resolve to the real page id on this environment, not a raw pasted id').toBeTruthy()
  expect(contactItem, 'the contact item must resolve to the real page id on this environment').toBeTruthy()
  expect(contactItem!.parent).toBe(aboutItem!.id)

  // Pulling it back must produce the same portable, slug-based identity, not the ids just
  // asserted above: those are this environment's own, and must never leak into the tracked file.
  const pullResult = await runCli(['menu', 'pull'])
  expect(pullResult.exitCode).toBe(0)
  const pulled = JSON.parse(readFileSync(join(dir, `${slug}.json`), 'utf8')) as {
    items: Array<{children: Array<{objectSlug: string}>; objectSlug: string}>
  }
  expect(pulled.items[0].objectSlug).toBe(aboutSlug)
  expect(pulled.items[0].children[0].objectSlug).toBe(contactSlug)
})

test('push fails clearly, before touching the menu, when an item references a slug that does not exist here', async ({
  projectDir,
  runCli,
}) => {
  const slug = `e2e-menu-ghost-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${slug}.json`),
    menuFile(slug, 'E2E Ghost Menu', [
      {
        children: [],
        classes: [],
        description: '',
        object: 'page',
        objectSlug: `e2e-does-not-exist-${Date.now()}`,
        target: '',
        title: '',
        type: 'post_type',
        url: null,
        xfn: '',
      },
    ]),
  )

  const result = await runCli(['menu', 'push'])

  expect(result.exitCode).not.toBe(0)
  expect(unwrap(result.stderr)).toContain('was found')

  const listResult = await runCli(['menu', 'list'])
  expect(listResult.stdout).not.toContain(slug)
})

test('modifying a pulled menu and pushing again updates the item on WordPress', async ({projectDir, request, runCli, wp}) => {
  const slug = `e2e-menu-edit-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${slug}.json`),
    menuFile(slug, 'E2E Edit Menu', [
      {
        children: [],
        classes: [],
        description: '',
        object: null,
        objectSlug: null,
        target: '',
        title: 'Original label',
        type: 'custom',
        url: '/original',
        xfn: '',
      },
    ]),
  )
  expect((await runCli(['menu', 'push'])).exitCode).toBe(0)

  expect((await runCli(['menu', 'pull'])).exitCode).toBe(0)
  const file = join(dir, `${slug}.json`)
  const menu = JSON.parse(readFileSync(file, 'utf8')) as {items: Array<Record<string, unknown>>}
  menu.items[0].title = 'Edited label'
  menu.items[0].url = '/edited'
  writeFileSync(file, JSON.stringify(menu))

  const pushResult = await runCli(['menu', 'push'])
  expect(pushResult.exitCode).toBe(0)

  const termId = await findMenuTermId(request, wp, slug)
  const response = await request.get(`${wp.url}/wp-json/wp/v2/menu-items?menus=${termId}`, {
    headers: {Authorization: authHeader(wp)},
  })
  const items = (await response.json()) as Array<{title: {rendered: string}; url: string}>
  expect(items).toHaveLength(1)
  expect(items[0].url).toBe('/edited')
})

test('pushes and pulls the active theme menu locations, mapping to a menu slug never a raw term id', async ({
  projectDir,
  request,
  runCli,
  wp,
}) => {
  const slug = `e2e-menu-loc-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, `${slug}.json`), menuFile(slug, 'E2E Location Menu', []))
  expect((await runCli(['menu', 'push'])).exitCode).toBe(0)

  await registerLocation(projectDir, runCli)
  writeFileSync(join(dir, 'menu-locations.json'), JSON.stringify({[LOCATION]: slug}))

  const pushResult = await runCli(['menu', 'push'])
  expect(pushResult.exitCode, output(pushResult)).toBe(0)

  const onSite = await request.get(`${wp.url}/wp-json/wp/v2/menu-locations/${LOCATION}`, {headers: {Authorization: authHeader(wp)}})
  expect((await onSite.json()) as {menu: number}).toMatchObject({menu: await findMenuTermId(request, wp, slug)})

  const listResult = await runCli(['menu', 'list'])
  expect(listResult.exitCode).toBe(0)
  expect(listResult.stdout).toContain(`${LOCATION}: ${slug}`)

  expect((await runCli(['menu', 'pull'])).exitCode).toBe(0)
  const pulledLocations = JSON.parse(readFileSync(join(dir, 'menu-locations.json'), 'utf8')) as Record<string, null | string>
  expect(pulledLocations[LOCATION]).toBe(slug)
})

test('menu diff reports no drift after a push + pull, then flags a local edit', async ({projectDir, runCli}) => {
  const slug = `e2e-menu-diff-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${slug}.json`),
    menuFile(slug, 'E2E Diff Menu', [
      {
        children: [],
        classes: [],
        description: '',
        object: null,
        objectSlug: null,
        target: '',
        title: '',
        type: 'custom',
        url: '/x',
        xfn: '',
      },
    ]),
  )
  expect((await runCli(['menu', 'push'])).exitCode).toBe(0)
  expect((await runCli(['menu', 'pull'])).exitCode).toBe(0)

  const inSync = await runCli(['menu', 'diff'])
  expect(inSync.exitCode, inSync.stdout + inSync.stderr).toBe(0)
  expect(inSync.stdout).toContain('Everything is in sync')

  const file = join(dir, `${slug}.json`)
  const menu = JSON.parse(readFileSync(file, 'utf8')) as {name: string}
  writeFileSync(file, JSON.stringify({...menu, name: `${menu.name} (edited)`}))

  const drifted = await runCli(['menu', 'diff'])
  expect(drifted.exitCode).toBe(1)
  expect(drifted.stdout).toContain('Drift detected')
})

test('warns, but does not fail, for a custom item pointing at a different domain', async ({projectDir, runCli}) => {
  const slug = `e2e-menu-offsite-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${slug}.json`),
    menuFile(slug, 'E2E Offsite Menu', [
      {
        children: [],
        classes: [],
        description: '',
        object: null,
        objectSlug: null,
        target: '_blank',
        title: 'Elsewhere',
        type: 'custom',
        url: 'https://elsewhere.example/path',
        xfn: '',
      },
    ]),
  )

  const result = await runCli(['menu', 'push'])

  expect(result.exitCode).toBe(0)
  expect(unwrap(result.stdout)).toContain('warning:')
  expect(existsSync(dir)).toBe(true)
})

test('a menu file still carrying the "warnings" key older pulls wrote pushes', async ({projectDir, runCli}) => {
  const slug = `e2e-menu-warnings-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, `${slug}.json`), JSON.stringify({items: [], name: 'E2E Warnings Menu', slug, warnings: []}))

  const result = await runCli(['menu', 'push'])

  expect(result.exitCode, result.stdout + result.stderr).toBe(0)
  expect((await runCli(['menu', 'list'])).stdout).toContain(slug)
})

test('a menu file with a misspelled key is a counted failure, never a green line', async ({projectDir, runCli}) => {
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'typo-a.json'), JSON.stringify({itmes: [], name: 'A', slug: 'e2e-typo-a'}))
  writeFileSync(join(dir, 'typo-b.json'), JSON.stringify({itmes: [], name: 'B', slug: 'e2e-typo-b'}))

  const result = await runCli(['menu', 'push'])

  expect(result.exitCode).not.toBe(0)
  const output = unwrap(result.stdout + result.stderr)
  expect(output).toContain('unknown key: "itmes"')
  expect(output).toContain('2 menus failed to push')
  expect(output).not.toMatch(/✔ Push typo-[ab]\.json/u)
})

test('a locations file holding only locations the theme does not register is skipped, and diff stays clean', async ({projectDir, runCli}) => {
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'menu-locations.json'), `${JSON.stringify({'e2e-gone-location': 'main'})}\n`)

  const push = await runCli(['menu', 'push'])
  expect(push.exitCode, push.stdout + push.stderr).toBe(0)
  expect(push.stdout).toContain('Skipped:')
  expect(push.stdout).not.toContain('Pushed: ')

  const diff = await runCli(['menu', 'diff'])
  // Other menus of this shared site may differ: only the locations file must not be reported.
  expect(diff.stdout + diff.stderr).not.toContain('menu-locations')
})

test('a pull and a push leave a locations file of another theme alone, and say nothing is to push', async ({projectDir, request, runCli, wp}) => {
  // Only on a theme with no menu location: the others write their own file.
  const registered = await request.get(`${wp.url}/wp-json/loopress/v1/menu-locations`, {headers: {Authorization: authHeader(wp)}})
  expect(registered.ok()).toBe(true)
  test.skip(Object.keys((await registered.json()) as object).length > 0, 'the active theme registers menu locations')

  const dir = join(projectDir, 'menus')
  const file = join(dir, 'menu-locations.json')
  mkdirSync(dir, {recursive: true})
  for (const content of ['{}\n', `${JSON.stringify({'e2e-gone-location': 'main'})}\n`]) {
    writeFileSync(file, content)
    const pull = await runCli(['menu', 'pull', '--yes'])
    expect(pull.exitCode, output(pull)).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(content)

    const dryRun = await runCli(['push', '--only', 'menu', '--dry-run'])
    expect(dryRun.exitCode, output(dryRun)).toBe(0)
    expect(dryRun.stdout).not.toContain('Would push')

    const push = await runCli(['push', '--only', 'menu', '--yes'])
    expect(push.exitCode, output(push)).toBe(0)
    expect(push.stdout).not.toContain('Pushed: ')
    expect(push.stdout).toContain('Nothing to push, everything is in sync.')
  }
})

test('a location pointing at a menu that does not exist answers a 4xx naming the menu', async ({projectDir, request, runCli, wp}) => {
  await registerLocation(projectDir, runCli)

  const missing = `e2e-no-such-menu-${Date.now()}`
  const response = await request.put(`${wp.url}/wp-json/loopress/v1/menu-locations`, {
    data: {[LOCATION]: missing},
    headers: {Authorization: authHeader(wp)},
  })

  expect(response.status()).toBeGreaterThanOrEqual(400)
  expect(response.status()).toBeLessThan(500)
  expect(JSON.stringify(await response.json())).toContain(missing)
})

// WordPress's own menu lookup also matches a menu by its name.
test('a push or a removal never reaches another menu that only has that slug as its name', async ({projectDir, request, runCli, wp}) => {
  const stamp = Date.now()
  const item = (title: string) => ({children: [], classes: [], description: '', object: null, objectSlug: null, target: '', title, type: 'custom', url: '/', xfn: ''})
  const created = await request.post(`${wp.url}/wp-json/loopress/v1/menus`, {
    data: {items: [item('Legal')], name: `footer-${stamp}`, slug: `other-${stamp}`},
    headers: {Authorization: authHeader(wp)},
  })
  expect(created.ok()).toBe(true)

  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, `footer-${stamp}.json`), menuFile(`footer-${stamp}`, `R&D ${stamp}`, [item('Mine')]))
  const push = await runCli(['menu', 'push', '--overwrite'])
  expect(push.exitCode, output(push)).toBe(0)

  const menu = async (slug: string) => {
    const response = await request.get(`${wp.url}/wp-json/loopress/v1/menus/${slug}`, {headers: {Authorization: authHeader(wp)}})
    return (await response.json()) as {items: Array<{title: string}>; name: string}
  }

  expect(await menu(`other-${stamp}`)).toMatchObject({items: [{title: 'Legal'}], name: `footer-${stamp}`})
  // The name holds an `&`, which WordPress stores HTML-encoded.
  expect(await menu(`footer-${stamp}`)).toMatchObject({items: [{title: 'Mine'}], name: `R&D ${stamp}`})
})

test('a custom item written with "object": "custom" and no objectSlug pushes once, then reads as unchanged', async ({projectDir, runCli}) => {
  const slug = `e2e-menu-custom-object-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(
    join(dir, `${slug}.json`),
    menuFile(slug, 'E2E Custom Object Menu', [
      {children: [], classes: [], description: '', object: 'custom', target: '', title: 'Docs', type: 'custom', url: '/docs', xfn: ''},
    ]),
  )

  const first = await runCli(['menu', 'push'])
  expect(first.exitCode, first.stdout + first.stderr).toBe(0)

  const second = await runCli(['menu', 'push'])
  expect(second.exitCode, second.stdout + second.stderr).toBe(0)
  expect(second.stdout).toContain('menus: 1 unchanged')
})

// WordPress hides an item whose page is in the trash: read without it, the pull wrote its children
// one level up, and the push flattened the menu for good.
test('an untouched pull then push keeps the items under a page that is in the trash', async ({projectDir, request, runCli, wp}) => {
  const slug = `e2e-trash-${Date.now()}`
  const parentSlug = `${slug}-parent`
  const parentId = await createPage(request, wp, parentSlug, 'Parent')
  const childId = await createPage(request, wp, `${slug}-child`, 'Child')
  const item = (objectSlug: string, children: unknown[] = []) => ({children, object: 'page', objectSlug, type: 'post_type'})
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  const file = join(dir, `${slug}.json`)
  writeFileSync(file, menuFile(slug, 'E2E Trash', [item(parentSlug, [item(`${slug}-child`)])]))
  const push = await runCli(['menu', 'push'])
  expect(push.exitCode, output(push)).toBe(0)

  const headers = {Authorization: authHeader(wp)}
  expect((await request.delete(`${wp.url}/wp-json/wp/v2/pages/${parentId}`, {headers})).ok()).toBe(true)

  const pull = await runCli(['menu', 'pull'])
  expect(pull.exitCode, output(pull)).toBe(0)
  expect(output(pull)).toContain(`links to "${parentSlug}" (page), which is in the trash`)
  // An edit elsewhere in the menu, so the push does write it.
  const pulled = JSON.parse(readFileSync(file, 'utf8')) as {items: Array<{children: unknown[]; objectSlug: string}>; name: string}
  expect(pulled.items).toMatchObject([{children: [{objectSlug: `${slug}-child`}], objectSlug: parentSlug}])
  writeFileSync(file, JSON.stringify({...pulled, name: 'E2E Trash renamed'}))
  const again = await runCli(['menu', 'push'])
  expect(again.exitCode, output(again)).toBe(0)

  expect((await request.post(`${wp.url}/wp-json/wp/v2/pages/${parentId}`, {data: {slug: parentSlug, status: 'publish'}, headers})).ok()).toBe(true)
  const items = await fetchMenuItems(request, wp, await findMenuTermId(request, wp, slug))
  const parent = items.find((entry) => entry.object_id === parentId)
  expect(items).toHaveLength(2)
  expect(items.find((entry) => entry.object_id === childId)?.parent).toBe(parent?.id)

  expect((await runCli(['menu', 'pull'])).exitCode).toBe(0)
  for (const id of [parentId, childId]) await request.delete(`${wp.url}/wp-json/wp/v2/pages/${id}?force=true`, {headers})
})

// A mega menu or an icon plugin keeps its data in the item's own meta, which the file never holds.
const ICON_HOOK = 'menu-icon'

async function registerIconMeta(projectDir: string, runCli: (args: string[]) => Promise<CliResult>): Promise<void> {
  const hooksDir = join(projectDir, 'hooks')
  mkdirSync(hooksDir, {recursive: true})
  writeFileSync(
    join(hooksDir, `${ICON_HOOK}.php`),
    [
      '<?php',
      '',
      'declare(strict_types=1);',
      '',
      'use Loopress\\Hooks\\Attribute\\Action;',
      '',
      'final class E2eMenuIcon',
      '{',
      "    #[Action('init')]",
      '    public function register(): void',
      '    {',
      "        register_post_meta('nav_menu_item', 'e2e_icon', ['show_in_rest' => true, 'single' => true, 'type' => 'string']);",
      '    }',
      '',
      '    // What many menu plugins do: no field in the request, no data kept.',
      "    #[Action('wp_update_nav_menu_item', acceptedArgs: 2)]",
      '    public function save(int $menuId, int $itemId): void',
      '    {',
      "        if (!defined('REST_REQUEST') || !str_contains((string) ($_SERVER['REQUEST_URI'] ?? ''), 'loopress')) {",
      '            return;',
      '        }',
      "        delete_post_meta($itemId, 'e2e_icon');",
      '    }',
      '}',
      '',
    ].join('\n'),
  )
  const push = await runCli(['hook', 'push'])
  expect(push.exitCode, output(push)).toBe(0)
}

test('a change to one item keeps the ids of the others and the data other plugins attached to them', async ({projectDir, request, runCli, wp}) => {
  await registerIconMeta(projectDir, runCli)
  try {
    const slug = `e2e-keep-${Date.now()}`
    const headers = {Authorization: authHeader(wp)}
    const item = (title: string, url: string, children: unknown[] = []) => ({children, classes: [], description: '', object: null, objectSlug: null, target: '', title, type: 'custom', url, xfn: ''})
    const dir = join(projectDir, 'menus')
    mkdirSync(dir, {recursive: true})
    const file = join(dir, `${slug}.json`)
    // "Offers" and "Sale" link to the same page.
    writeFileSync(file, menuFile(slug, 'E2E Keep', [item('Home', '/'), item('Offers', '/shop'), item('Sale', '/shop', [item('Shoes', '/shoes')]), item('Old', '/old')]))
    const first = await runCli(['menu', 'push'])
    expect(first.exitCode, output(first)).toBe(0)

    type Item = {id: number; menu_order: number; meta: {e2e_icon: string}; parent: number; title: {rendered: string}}
    const termId = await findMenuTermId(request, wp, slug)
    const read = async () => {
      const response = await request.get(`${wp.url}/wp-json/wp/v2/menu-items?menus=${termId}&per_page=100`, {headers})
      expect(response.ok()).toBe(true)
      return new Map(((await response.json()) as Item[]).map((entry) => [entry.title.rendered, entry]))
    }

    const before = await read()
    expect(before.size).toBe(5)
    for (const [title, {id}] of before) {
      const saved = await request.post(`${wp.url}/wp-json/wp/v2/menu-items/${id}`, {data: {meta: {e2e_icon: `icon-${title}`}}, headers})
      expect(saved.ok(), await saved.text()).toBe(true)
    }

    // "Home" renamed, "Sale" moved before "Offers", "Old" removed, "New" added.
    writeFileSync(file, menuFile(slug, 'E2E Keep', [item('Start', '/'), item('New', '/new'), item('Sale', '/shop', [item('Shoes', '/shoes')]), item('Offers', '/shop')]))
    const second = await runCli(['menu', 'push'])
    expect(second.exitCode, output(second)).toBe(0)

    const after = await read()
    expect(new Set(after.keys())).toEqual(new Set(['New', 'Offers', 'Sale', 'Shoes', 'Start']))
    for (const [title, was] of [['Offers', 'Offers'], ['Sale', 'Sale'], ['Shoes', 'Shoes'], ['Start', 'Home']]) {
      expect(after.get(title), title).toMatchObject({id: before.get(was)!.id, meta: {e2e_icon: `icon-${was}`}})
    }

    expect(after.get('New')?.meta.e2e_icon).toBe('')
    expect(after.get('Shoes')?.parent).toBe(after.get('Sale')?.id)
    const diff = await runCli(['menu', 'diff'])
    expect(diff.stdout).not.toContain(slug)
  } finally {
    await runCli(['hook', 'rm', ICON_HOOK, '--yes'])
  }
})

test('a slug WordPress would rewrite is refused by validate and push, naming the right one', async ({projectDir, runCli}) => {
  const slug = `Up-Case-${Date.now()}`
  const dir = join(projectDir, 'menus')
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'up-case.json'), menuFile(slug, 'E2E Up Case', []))

  for (const command of [['validate'], ['menu', 'push']]) {
    const result = await runCli(command)
    expect(result.exitCode, output(result)).not.toBe(0)
    expect(unwrap(output(result))).toContain(`"${slug.toLowerCase()}"`)
  }

  expect((await runCli(['menu', 'list'])).stdout).not.toContain(slug.toLowerCase())
})
