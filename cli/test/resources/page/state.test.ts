import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {outsideEdits} from '../../../src/core/push-plan.js'
import {pageStateProvider} from '../../../src/resources/page/state.js'

const PAGE = {fullWidth: false, hideTitle: false, html: '<p>Hi</p>', link: 'https://acme.com/about', slug: 'about', status: 'publish', template: '', title: 'About'}

// A push blanks the page's post_content: one written outside Loopress must be seen before that.
describe('pageStateProvider and post_content', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-page-state-'))
    writeFileSync(join(dir, 'about.html'), '<!--\ntitle: About\nstatus: publish\n-->\n<p>Hi</p>')
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const site = async (page: Record<string, unknown>) => pageStateProvider.remote({get: async () => [page]} as unknown as WpClient, () => {}, dir)

  it('shows a post_content written on the site as a change the push would overwrite', async () => {
    const local = await pageStateProvider.local(dir, () => {})
    const remote = await site({...PAGE, content: 'typed elsewhere'})

    expect(remote.get('about')).toMatchObject({content: 'typed elsewhere'})
    expect(outsideEdits(local, remote, await site({...PAGE, content: ''}))).toEqual(['about'])
  })

  it('reads a page with none, or from a plugin that does not say, like its file', async () => {
    const local = await pageStateProvider.local(dir, () => {})

    expect(await site({...PAGE, content: ''})).toEqual(local)
    expect(await site(PAGE)).toEqual(local)
  })

  it('never counts a post_content it has seen as accepted, so a push keeps stopping', async () => {
    const local = await pageStateProvider.local(dir, () => {})
    const remote = await site({...PAGE, content: 'typed elsewhere'})

    const baseline = pageStateProvider.matchBaseline?.(remote, remote) ?? remote

    expect(outsideEdits(local, remote, baseline)).toEqual(['about'])
  })
})
