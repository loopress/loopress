import {confirm} from '@inquirer/prompts'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {isInteractive} from '../../../src/adapters/prompts/interactive.js'
import {readSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import Push from '../../../src/commands/page/push.js'
import {type Page, readLocalPages} from '../../../src/resources/page/format.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: vi.fn(() => false)}))

type PushInternals = {
  collectedWarnings: Set<string>
  dryRun: boolean
  failedCount: number
  localConfig: {pageDir?: string; rootDir?: string}
  overwrite: boolean
  parse: () => Promise<{args: {slug?: string}}>
  pushPage(page: Page, task?: {output: string}): Promise<boolean>
  recordSuccess: () => Promise<void>
  run(): Promise<unknown>
  siteConfig: unknown
  wpClient: {get: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>}
}

const notManaged = (): Error =>
  new Error('A page with slug "about" already exists and is not managed by Loopress.', {
    cause: {response: {body: JSON.stringify({code: 'loopress_page_not_managed', error: 'x'}), statusCode: 409}},
  })

const page: Page = {fullWidth: false, hideTitle: false, html: '<p>x</p>', slug: 'about', status: 'draft', template: '', title: 'About'}

function makeCommand(put = vi.fn()): PushInternals {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  const internals = cmd as unknown as PushInternals
  internals.wpClient = {get: vi.fn().mockResolvedValue([]), put}
  internals.siteConfig = makeEnv('local')
  internals.recordSuccess = async () => {}
  return internals
}

describe('page push', () => {
  describe('pushPage', () => {
    it('PUTs slug, title, status and html to loopress/v1/pages', async () => {
      const put = vi.fn().mockResolvedValueOnce({...page, link: 'https://example.test/about/'})
      const cmd = makeCommand(put)
      const task = {output: ''}

      await cmd.pushPage(page, task)

      expect(put).toHaveBeenCalledWith('loopress/v1/pages', page)
      expect(task.output).toBe('Pushed: about (draft) https://example.test/about/')
    })

    it('says when the push made home the site front page', async () => {
      const put = vi.fn().mockResolvedValueOnce({...page, frontPage: 'set', link: 'https://example.test/', status: 'publish'})
      const cmd = makeCommand(put)
      const task = {output: ''}

      await cmd.pushPage({...page, slug: 'home', status: 'publish'}, task)

      expect(task.output).toBe('Pushed: home (publish) https://example.test/ (now the site front page)')
    })

    it('surfaces the server refusal and counts the failure', async () => {
      const cmd = makeCommand(vi.fn().mockRejectedValueOnce(new Error('Page "about" is in the trash.')))
      const task = {output: ''}

      await expect(cmd.pushPage(page, task)).rejects.toThrow('in the trash')

      expect(task.output).toBe('Failed to push about: Page "about" is in the trash.')
      expect(cmd.failedCount).toBe(1)
    })
  })

  describe('run', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-page-push-test-'))
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    it('refuses the whole push before any network call when the directory holds a bad file', async () => {
      writeFileSync(join(dir, 'about.html'), '<p/>')
      writeFileSync(join(dir, 'evil.php'), '<?php')
      const put = vi.fn()
      const cmd = makeCommand(put)
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {}})

      await expect(cmd.run()).rejects.toThrow('only .html files are allowed')
      expect(put).not.toHaveBeenCalled()
    })

    it('pushes only the requested slug', async () => {
      writeFileSync(join(dir, 'about.html'), '<!-- status: publish -->\n<p>a</p>')
      writeFileSync(join(dir, 'contact.html'), '<p>c</p>')
      const put = vi.fn().mockResolvedValue({link: '', status: 'publish'})
      const cmd = makeCommand(put)
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {slug: 'about'}})

      const result = await cmd.run()

      expect(result).toEqual({pushed: ['about'], status: 'success'})
      expect(put).toHaveBeenCalledTimes(1)
      expect(put).toHaveBeenCalledWith('loopress/v1/pages', {
        expectedRevision: '',
        fullWidth: false,
        hideTitle: false,
        html: '<p>a</p>',
        slug: 'about',
        status: 'publish',
        template: '',
        title: 'About',
      })
    })

    it('pushes every page when no slug is given and reports success', async () => {
      writeFileSync(join(dir, 'about.html'), '<p>a</p>')
      writeFileSync(join(dir, 'contact.html'), '<p>c</p>')
      const put = vi.fn().mockResolvedValue({link: '', status: 'draft'})
      const cmd = makeCommand(put)
      const logs = (cmd as unknown as {log: ReturnType<typeof vi.fn>}).log
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {}})

      const result = await cmd.run()

      expect(result).toEqual({pushed: ['about', 'contact'], status: 'success'})
      expect(logs).toHaveBeenCalledWith('Found 2 pages to push')
      expect(logs).toHaveBeenCalledWith('All pages pushed.')
    })

    it('errors on an unknown slug before any network call', async () => {
      writeFileSync(join(dir, 'about.html'), '<p>a</p>')
      const put = vi.fn()
      const cmd = makeCommand(put)
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {slug: 'missing'}})

      await expect(cmd.run()).rejects.toThrow(`No page "missing" in ${dir} (expected missing.html).`)
      expect(put).not.toHaveBeenCalled()
    })

    it('returns a dry-run status without any write on a dry run', async () => {
      writeFileSync(join(dir, 'about.html'), '<p>a</p>')
      const put = vi.fn()
      const cmd = makeCommand(put)
      cmd.dryRun = true
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue([])
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {}})

      const result = await cmd.run()

      expect(result).toEqual({changes: [{id: 'about', status: 'created'}], pushed: ['about'], status: 'dry-run'})
      expect(put).not.toHaveBeenCalled()
    })

    it('warns about an absolute URL to another environment of the project on a dry run', async () => {
      writeFileSync(join(dir, 'about.html'), '<a href="https://staging.example.com/contact">c</a> <a href="/team">t</a>')
      const cmd = makeCommand()
      cmd.dryRun = true
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue([])
      ;(cmd as unknown as {projectEnvironments: unknown}).projectEnvironments = [
        {name: 'local', url: 'http://localhost:8080'},
        {name: 'staging', url: 'https://staging.example.com'},
      ]
      cmd.siteConfig = {...makeEnv('local'), url: 'http://localhost:8080'}
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {}})

      await cmd.run()

      const {warn} = cmd as unknown as {warn: ReturnType<typeof vi.fn>}
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[dry-run] pages/about links to the "staging" environment'))
    })

    it('errors with the failed count instead of reporting success', async () => {
      writeFileSync(join(dir, 'about.html'), '<p>a</p>')
      const cmd = makeCommand(vi.fn().mockRejectedValue(new Error('boom')))
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {}})

      await expect(cmd.run()).rejects.toThrow('1 page failed to push.')
    })
  })

  describe('taking over a page Loopress did not create', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-page-adopt-test-'))
      writeFileSync(join(dir, 'about.html'), '<p>a</p>')
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
      vi.mocked(isInteractive).mockReturnValue(false)
    })

    const CONTACT = {content: 'Call', revision: 'r1', slug: 'about', status: 'publish', template: '', title: 'About'}

    // A site with one page made in wp-admin, taken over by the PUT, unless `plugin` is too old to list it.
    function makeRunCommand(options: {plugin?: 'old'; put?: Parameters<typeof makeCommand>[0]} = {}): PushInternals {
      const {plugin, put = vi.fn().mockResolvedValue({link: '', status: 'draft'})} = options
      const cmd = makeCommand(put)
      cmd.wpClient.get = vi.fn(async (path: string) => {
        if (path.startsWith('loopress/v1/page-takeovers')) {
          if (plugin === 'old') throw new Error('No route', {cause: {response: {body: '{"code":"rest_no_route"}', statusCode: 404}}})
          return [CONTACT]
        }

        return []
      })
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {}})
      return cmd
    }

    const warnings = (cmd: PushInternals) => (cmd as unknown as {warn: ReturnType<typeof vi.fn>}).warn.mock.calls.flat().join('\n')

    it('names the takeover with --overwrite, and only replaces the page it read', async () => {
      const cmd = makeRunCommand()
      cmd.overwrite = true

      await cmd.run()

      expect(cmd.wpClient.put).toHaveBeenCalledWith('loopress/v1/pages', expect.objectContaining({adopt: true, expectedRevision: 'r1', slug: 'about'}))
      expect(warnings(cmd)).toContain('take over about (published, will become draft)')
      expect(warnings(cmd)).not.toContain('Pass --overwrite')
    })

    it('names the takeover on a dry run', async () => {
      const cmd = makeRunCommand()
      cmd.dryRun = true

      const result = await cmd.run()

      expect(result).toMatchObject({changes: [{id: 'about', status: 'changed'}], status: 'dry-run'})
      expect(warnings(cmd)).toContain('take over about (published, will become draft)')
      expect(cmd.wpClient.put).not.toHaveBeenCalled()
    })

    it.each([
      ['publish', [], true],
      ['publish', ['it is the site front page (Settings > Reading)'], false],
      ['draft', ['it is the site front page (Settings > Reading)'], true],
      ['draft', [], false],
    ])('flags a dry run whose unchanged home (%s, references %j) would change the front page: %s', async (status, references, rewrites) => {
      writeFileSync(join(dir, 'home.html'), `<!--\n  title: Home\n  status: ${status}\n-->\n<p>h</p>\n`)
      const cmd = makeRunCommand()
      cmd.dryRun = true
      const site = {revision: 'r2', slug: 'home', status, template: '', title: 'Home'}
      let html = ''
      cmd.wpClient.get = vi.fn(async (path: string) => {
        if (path === 'loopress/v1/pages/home') return {references}
        return path === 'loopress/v1/pages' ? [{...site, html}] : []
      })
      html = (await readLocalPages(dir)).pages.find((local) => local.slug === 'home')?.html ?? ''

      const result = await cmd.run()

      expect((result as {rewrites?: boolean}).rewrites ?? false).toBe(rewrites)
    })

    it('saves the page as it was in the rollback snapshot', async () => {
      const pushed = {...page, html: '<p>a</p>', link: ''}
      const site: unknown[] = []
      const cmd = makeRunCommand({put: vi.fn(async () => {
        site.push(pushed)
        return pushed
      })})
      cmd.overwrite = true
      const get = cmd.wpClient.get as unknown as (path: string) => Promise<unknown>
      cmd.wpClient.get = vi.fn(async (path: string): Promise<unknown> => (path === 'loopress/v1/pages' ? [...site] : get(path)))

      await cmd.run()

      const snapshot = await readSnapshot(dir, 'page', 'local')
      expect(snapshot.beforeState).toEqual({about: {content: 'Call', managed: false, status: 'publish', template: '', title: 'About'}})
      expect(snapshot.afterState).toEqual({about: {html: '<p>a</p>', status: 'draft', title: 'About'}})
    })

    it('refuses the page without a terminal to ask in, naming --overwrite, and pushes the others', async () => {
      writeFileSync(join(dir, 'team.html'), '<p>t</p>')
      const cmd = makeRunCommand()

      await expect(cmd.run()).rejects.toThrow('1 page failed to push.')

      expect(warnings(cmd)).toContain('not created by Loopress: take over about')
      expect(warnings(cmd)).toContain('--overwrite')
      expect(confirm).not.toHaveBeenCalled()
      expect(cmd.wpClient.put).toHaveBeenCalledTimes(1)
      expect(cmd.wpClient.put).toHaveBeenCalledWith('loopress/v1/pages', expect.objectContaining({slug: 'team'}))
    })

    it('asks once, then takes the page over', async () => {
      vi.mocked(isInteractive).mockReturnValue(true)
      vi.mocked(confirm).mockResolvedValueOnce(true)
      const cmd = makeRunCommand()

      expect(await cmd.run()).toEqual({pushed: ['about'], status: 'success'})
      expect(cmd.wpClient.put).toHaveBeenCalledWith('loopress/v1/pages', expect.objectContaining({adopt: true}))
    })

    it('writes nothing when the takeover is declined', async () => {
      vi.mocked(isInteractive).mockReturnValue(true)
      vi.mocked(confirm).mockResolvedValueOnce(false)
      const cmd = makeRunCommand()

      await expect(cmd.run()).rejects.toThrow('1 page failed to push.')
      expect(cmd.wpClient.put).not.toHaveBeenCalled()
    })

    it('never takes a page over on a plugin too old to give it back', async () => {
      const put = vi.fn().mockRejectedValue(notManaged())
      const cmd = makeRunCommand({plugin: 'old', put})
      cmd.overwrite = true

      await expect(cmd.run()).rejects.toThrow('1 page failed to push.')

      expect(put).toHaveBeenCalledTimes(1)
      expect(put).not.toHaveBeenCalledWith('loopress/v1/pages', expect.objectContaining({adopt: true}))
    })
  })

  // The site answers 412 when the page is no longer the one the push read.
  describe('a page edited while the push runs', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-page-race-test-'))
      writeFileSync(join(dir, 'about.html'), '<p>a</p>')
      writeFileSync(join(dir, 'team.html'), '<p>t</p>')
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    function makeRacingCommand(): PushInternals {
      const site = [{...page, link: '', revision: 'read-about'}, {...page, link: '', revision: 'read-team', slug: 'team'}]
      const cmd = makeCommand(vi.fn(async (_path: string, body: {expectedRevision?: string; slug: string}) => {
        if (body.slug === 'about' && body.expectedRevision === 'read-about') {
          throw new Error('Page "about" changed', {cause: {response: {body: '{"error":"changed"}', statusCode: 412}}})
        }

        return {link: '', status: 'draft'}
      }))
      cmd.wpClient.get = vi.fn(async (path: string) => {
        if (path === 'loopress/v1/pages') return site
        return path === 'loopress/v1/pushes' ? {resources: []} : []
      })
      cmd.localConfig = {pageDir: '.', rootDir: dir}
      cmd.parse = async () => ({args: {}})
      return cmd
    }

    it('is refused, the others are written', async () => {
      const cmd = makeRacingCommand()

      await expect(cmd.run()).rejects.toThrow('1 page failed to push.')

      expect(cmd.wpClient.put).toHaveBeenCalledWith('loopress/v1/pages', expect.objectContaining({expectedRevision: 'read-team', slug: 'team'}))
      expect([...cmd.collectedWarnings].join('\n')).toContain('page "about" changed on')
    })

    it('is overwritten with --overwrite', async () => {
      const cmd = makeRacingCommand()
      cmd.overwrite = true

      expect(await cmd.run()).toEqual({pushed: ['about', 'team'], status: 'success'})
    })
  })

  describe('pushPage dry run', () => {
    it('reports the slug and status without calling WordPress', async () => {
      const put = vi.fn()
      const cmd = makeCommand(put)
      cmd.dryRun = true
      const task = {output: ''}

      await cmd.pushPage(page, task)

      expect(put).not.toHaveBeenCalled()
      expect(task.output).toBe('[dry-run] Would push: about (draft)')
    })
  })
})
