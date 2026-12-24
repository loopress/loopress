import {expect, test} from './helpers/environment.js'
import {restDelete, restGet, restPost, uniqueSlug} from './helpers/rest.js'

interface ArgSchema {
  enum?: unknown[]
  required?: boolean
  type?: string | string[]
}

interface RouteIndex {
  routes: Record<string, {endpoints: Array<{args: Record<string, ArgSchema> | []; methods: string[]}>}>
}

// WordPress validates the arguments before it asks for the permission, so every call needs valid
// ones: a 400 would say nothing about the permission. They all name things that do not exist, so
// a route left open by mistake changes as little as possible.
const VALUES: Record<string, unknown> = {namespace: 'e2e-none/v1', package: 'e2e/none'}
const VALUES_BY_TYPE: Record<string, unknown> = {array: [], boolean: false, integer: 0, number: 0, object: {}}

function sampleValue(name: string, schema: ArgSchema): unknown {
  return VALUES[name] ?? schema.enum?.[0] ?? VALUES_BY_TYPE[String(schema.type)] ?? 'e2e-none'
}

// '/snippets/(?P<id>\d+)' becomes '/snippets/999999999', '(?P<type>a|b)' becomes 'a'. The pattern of
// a parameter may hold one level of groups itself, like the slug of a page.
function samplePath(route: string): string {
  return route.replaceAll(/\(\?P<\w+>((?:[^()]|\([^()]*\))*)\)/g, (_, pattern: string) => {
    if (pattern === String.raw`\d+`) return '999999999'
    return /^[a-z-]+(?:\|[a-z-]+)+$/.test(pattern) ? pattern.split('|')[0] : 'e2e-none'
  })
}

// The routes come from the site, not from a list kept here: a new one is covered the day it is added.
test('every loopress/v1 route refuses a visitor and an editor', async ({request, wp}) => {
  test.setTimeout(120_000)

  const index = (await (await restGet(request, wp, 'loopress/v1')).json()) as RouteIndex
  const calls = Object.entries(index.routes)
    .filter(([route]) => route !== '/loopress/v1') // the index itself, public like any WordPress namespace
    .flatMap(([route, {endpoints}]) =>
      endpoints.flatMap(({args, methods}) => {
        // A parameter of the path is already in the URL, and the body would override it.
        const required = Object.entries(args).filter(([name, schema]) => schema.required && !route.includes(`(?P<${name}>`))
        const data = Object.fromEntries(required.map(([name, schema]) => [name, sampleValue(name, schema)]))
        return methods.map((method) => ({data, method, route}))
      }),
    )
  // An empty or partial index would make the test pass without checking anything.
  expect(calls.length).toBeGreaterThan(50)

  const username = uniqueSlug('e2eeditor')
  const user = await restPost(request, wp, 'wp/v2/users', {
    email: `${username}@example.com`,
    password: `pw-${username}`,
    roles: ['editor'],
    username,
  })
  expect(user.ok(), await user.text()).toBe(true)
  const {id} = (await user.json()) as {id: number}

  try {
    const created = await restPost(request, wp, `wp/v2/users/${id}/application-passwords`, {name: 'e2e'})
    expect(created.ok(), await created.text()).toBe(true)
    const {password} = (await created.json()) as {password: string}
    const editor = {Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`}

    // Proves the credentials work: a rejected login would be refused everywhere too.
    const me = await request.get(`${wp.url}/wp-json/wp/v2/users/me`, {headers: editor})
    expect(((await me.json()) as {id: number}).id).toBe(id)

    const notRefused: string[] = []
    for (const {data, method, route} of calls) {
      const url = `${wp.url}/wp-json${samplePath(route)}`
      const input = method === 'GET' ? {params: data as Record<string, string>} : {data}
      for (const [who, headers, status] of [['visitor', {}, 401], ['editor', editor, 403]] as const) {
        const response = await request.fetch(url, {...input, headers, method})
        // `rest_forbidden` is WordPress's own answer to a permission callback that says no. Any other
        // refusal (bad argument, unknown item, "local sites only") does not prove the role was checked.
        const body = await response.text()
        if (response.status() !== status || !body.includes('"rest_forbidden"')) {
          notRefused.push(`${who} ${method} ${route}: ${response.status()} ${body.slice(0, 150)}`)
        }
      }
    }

    expect(notRefused).toEqual([])
  } finally {
    await restDelete(request, wp, `wp/v2/users/${id}?force=true&reassign=1`)
  }
})
