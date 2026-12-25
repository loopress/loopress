import {existsSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {describe, expect, it} from 'vitest'

import {SERVER_INSTRUCTIONS} from '../src/instructions.js'

const DOCS = fileURLToPath(new URL('../../documentation/src/content/docs', import.meta.url))

describe('SERVER_INSTRUCTIONS', () => {
  // A renamed doc page would otherwise send every agent to a 404 for that resource's format.
  it('links only doc pages that exist', () => {
    const slugs = [...SERVER_INSTRUCTIONS.matchAll(/https:\/\/docs\.loopress\.dev\/([\w/-]+)\//g)].map((m) => m[1])
    expect(slugs.length).toBeGreaterThan(10)
    const missing = slugs.filter((slug) => !['.md', '.mdx', '/index.md', '/index.mdx'].some((ext) => existsSync(join(DOCS, slug + ext))))
    expect(missing).toEqual([])
  })

  it('guides the choice of a resource', () => {
    expect(SERVER_INSTRUCTIONS).toContain('Choosing a resource')
    expect(SERVER_INSTRUCTIONS).toContain('https://docs.loopress.dev/which-one/')
    expect(SERVER_INSTRUCTIONS).toMatch(/dynamic block in blocks\/, not a shortcode/)
    expect(SERVER_INSTRUCTIONS).toContain('block pattern in patterns/')
    expect(SERVER_INSTRUCTIONS).not.toMatch(/\bapi\//)
  })

  // app_list only gives the committed build: files sent before a failure do not show there.
  it('sends a partial app push to a new dry run, not to app_list', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/dry run again\. After app_push, that dry run lists[^.]*app_list does not show it/)
  })

  // It said apps have no rollback, long after app_rollback shipped.
  it('says every resource can be rolled back, which the tools allow', async () => {
    const names: string[] = []
    const dir = fileURLToPath(new URL('../src/tools/', import.meta.url))
    for (const file of readdirSync(dir)) {
      const module = (await import(/* @vite-ignore */ pathToFileURL(dir + file).href)) as Record<string, unknown>
      for (const [name, register] of Object.entries(module)) {
        if (name.startsWith('register') && typeof register === 'function') {
          ;(register as (server: unknown) => void)({registerTool: (tool: string) => names.push(tool)})
        }
      }
    }

    // `push` runs them all, `theme_push` is the versions, the child theme and the styles.
    const pushes = names.filter((name) => name.endsWith('_push') && name !== 'theme_push')
    expect(pushes.length).toBeGreaterThan(15)
    expect(pushes.filter((name) => !names.includes(name.replace(/_push$/, '_rollback')))).toEqual([])
    expect(SERVER_INSTRUCTIONS).toContain('Every resource has a _rollback tool')
  })
})
