import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {outsideEdits} from '../../../src/core/push-plan.js'
import {type Page} from '../../../src/resources/page/format.js'
import {pageStateProvider} from '../../../src/resources/page/state.js'
import {describeTakeover} from '../../../src/resources/page/takeover.js'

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

// `lps page push --overwrite` takes such a page over, and asks for it on its own.
describe('pageStateProvider and pages Loopress does not manage', () => {
  const CONTACT = {content: 'Call', revision: 'r1', slug: 'contact', status: 'publish', template: '', title: 'Contact'}
  const wp = {get: async (path: string) => (path === 'loopress/v1/pages' ? [PAGE] : [CONTACT])} as unknown as WpClient
  const unmanaged = {content: 'Call', managed: false, status: 'publish', template: '', title: 'Contact'}

  it('reads them only at the slugs a snapshot names', async () => {
    expect((await pageStateProvider.remote(wp, () => {}, '')).keys().toArray()).toEqual(['about'])
    expect((await pageStateProvider.remote(wp, () => {}, '', ['about', 'contact'])).get('contact')).toEqual(unmanaged)
  })

  it('is no outside change, nor one deleted on the site', () => {
    const local = new Map([['contact', {html: '<p>v2</p>', status: 'draft', title: 'Contact'}]])
    const refused = (baseline: Map<string, unknown>, remote: Map<string, unknown>) => outsideEdits(local, remote, pageStateProvider.matchBaseline?.(baseline, remote) ?? baseline)

    expect(refused(new Map(), new Map([['contact', unmanaged]]))).toEqual([])
    expect(refused(new Map([['contact', unmanaged]]), new Map([['contact', {...unmanaged, content: 'edited'}]]))).toEqual([])
    expect(refused(new Map([['contact', unmanaged]]), new Map())).toEqual([])
  })
})

describe('describeTakeover', () => {
  const site = {content: '', revision: 'r1', slug: 'contact', status: 'publish', template: '', title: 'Contact'}
  const file: Page = {fullWidth: false, hideTitle: false, html: '', slug: 'contact', status: 'draft', template: '', title: 'Contact'}

  it('names the status, and the title and template that change', () => {
    expect(describeTakeover(site, file)).toBe('take over contact (published, will become draft)')
    expect(describeTakeover(site, {...file, status: 'publish'})).toBe('take over contact (stays published)')
    expect(describeTakeover({...site, status: 'private'}, {...file, status: 'publish', template: 'wide', title: 'Contact us'})).toBe(
      'take over contact (private, will become published, title "Contact" will become "Contact us", template "default" will become "wide")',
    )
  })
})
