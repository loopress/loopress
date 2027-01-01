import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {activateExclusions} from '../../../../src/adapters/files/exclude.js'
import Push from '../../../../src/commands/theme/child/push.js'
import {stubCapabilities} from '../../../helpers/capabilities.js'
import {fakeOclifConfig, silenceLogs} from '../../../helpers/oclif.js'
import {makeEnv} from '../../../helpers/project-fixtures.js'
import {sha256} from '../../../helpers/sha256.js'

type PushInternals = {
  dryRun: boolean
  localConfig: {activateChildTheme?: boolean; partDir?: string; rootDir?: string; templateDir?: string}
  parse: () => Promise<unknown>
  recordSuccess: () => Promise<void>
  run(): Promise<unknown>
  siteConfig: unknown
  warn: ReturnType<typeof vi.fn>
  wpClient: {get?: ReturnType<typeof vi.fn>; post?: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>}
}

const child = {active: true, customized: [], exists: true, outsideChanges: [], parent: 'twentytwentyfive', parts: [], recorded: true, stylesheet: 'twentytwentyfive-loopress', templates: [], unknownBlocks: []}

describe('template push', () => {
  let dir: string

  function makeCommand(put = vi.fn().mockResolvedValue(child)): PushInternals {
    const cmd = new Push([], fakeOclifConfig)
    const {log} = silenceLogs(cmd)
    ;(cmd as unknown as {logSpy: typeof log}).logSpy = log
    const internals = cmd as unknown as PushInternals
    internals.wpClient = {get: vi.fn().mockResolvedValue(child), post: vi.fn().mockResolvedValue({}), put}
    internals.siteConfig = makeEnv('local')
    internals.recordSuccess = async () => {}
    internals.localConfig = {rootDir: dir}
    internals.parse = async () => ({})
    internals.warn = vi.fn()
    return internals
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-template-push-test-'))
    mkdirSync(join(dir, 'theme', 'templates'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'templates', '.keep'), '')
    mkdirSync(join(dir, 'theme', 'parts'), {recursive: true})
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('PUTs every template and part to the child theme endpoint in one request', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:post-content /-->')
    writeFileSync(join(dir, 'theme', 'parts', 'header.html'), '<p>h</p>')
    const put = vi.fn().mockResolvedValue(child)

    const result = await makeCommand(put).run()

    expect(put).toHaveBeenCalledWith('loopress/v1/child-theme', {
      assets: [],
      blocks: [],
      parts: [{area: 'header', html: '<p>h</p>', slug: 'header', title: 'Header'}],
      style: '',
      templates: [{html: '<!-- wp:post-content /-->', slug: 'single'}],
    }, {retry: {limit: 0}})
    expect(result).toEqual({
      active: true,
      blockStyles: [],
      customized: [],
      parts: ['header'],
      status: 'success',
      stylesheet: 'twentytwentyfive-loopress',
      templates: ['single'],
      unknownBlocks: [],
    })
  })

  it('writes nothing when the child theme on the site already holds every file', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:post-content /-->')
    const put = vi.fn().mockResolvedValue(child)
    const cmd = makeCommand(put)
    cmd.wpClient.get = vi.fn().mockResolvedValue({...child, assets: {}, css: {}, generatedCurrent: true, templates: [{html: '<!-- wp:post-content /-->', slug: 'single'}]})

    const result = await cmd.run()

    expect(put).not.toHaveBeenCalled()
    expect(cmd.wpClient.post).not.toHaveBeenCalledWith('loopress/v1/snapshots', expect.anything())
    expect(result).toMatchObject({status: 'success', stylesheet: 'twentytwentyfive-loopress'})
  })

  it('writes the child theme when the files it generates from the parent are stale', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:post-content /-->')
    const put = vi.fn().mockResolvedValue(child)
    const cmd = makeCommand(put)
    cmd.wpClient.get = vi.fn().mockResolvedValue({...child, assets: {}, css: {}, generatedCurrent: false, templates: [{html: '<!-- wp:post-content /-->', slug: 'single'}]})

    await cmd.run()

    expect(put).toHaveBeenCalledTimes(1)
  })

  it('says on a dry run that stale generated files would be written, though no listed file changes', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:post-content /-->')
    const cmd = makeCommand()
    cmd.wpClient.get = vi.fn().mockResolvedValue({...child, assets: {}, css: {}, generatedCurrent: false, templates: [{html: '<!-- wp:post-content /-->', slug: 'single'}]})
    cmd.dryRun = true

    expect(await cmd.run()).toMatchObject({rewrites: true, status: 'dry-run'})
  })

  it('writes the child theme when a template changed', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:post-content /-->')
    const put = vi.fn().mockResolvedValue(child)
    const cmd = makeCommand(put)
    cmd.wpClient.get = vi.fn().mockResolvedValue({...child, css: {}, templates: [{html: '<!-- wp:post-title /-->', slug: 'single'}]})

    await cmd.run()

    expect(put).toHaveBeenCalledTimes(1)
  })

  it('lists the files the push removes from the child theme before it writes', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:post-content /-->')
    const order: string[] = []
    const put = vi.fn().mockImplementation(async () => {
      order.push('put')
      return child
    })
    const cmd = makeCommand(put)
    const log = (cmd as unknown as {logSpy: ReturnType<typeof vi.fn>}).logSpy
    log.mockImplementation((message: string) => {
      if (message.startsWith('Removing')) order.push(message)
    })
    cmd.wpClient.get = vi.fn().mockResolvedValue({
      ...child,
      css: {'blocks/core/button.css': sha256('a{}')},
      parts: [{area: 'footer', html: '<p>f</p>', slug: 'footer', title: 'Footer'}],
      templates: [{html: '<!-- wp:post-content /-->', slug: 'single'}, {html: '<p>old</p>', slug: 'old'}],
    })

    await cmd.run()

    expect(order).toEqual(['Removing what the project no longer has: templates/old, parts/footer, css/blocks/core/button.css', 'put'])
  })

  it('fails with the site error as it is when the write fails, nothing to report as partial', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:post-content /-->')
    const cmd = makeCommand(vi.fn().mockRejectedValue(new Error('HTTP 500')))

    await expect(cmd.run()).rejects.toThrow('HTTP 500')
    expect(cmd.warn).not.toHaveBeenCalledWith(expect.stringContaining('stopped partway'))
  })

  describe('with an exclude for this environment in loopress.json', () => {
    const exclude = (): void => {
      activateExclusions({config: {environments: {local: {exclude: ['theme/templates/*-games.html']}}, rootDir: dir}, cwd: dir, envName: 'local', honors: true})
    }

    afterEach(() => {
      activateExclusions({config: {}, cwd: dir, envName: 'local', honors: false})
    })

    it('neither pushes an excluded template nor removes the site copy', async () => {
      writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<p/>')
      writeFileSync(join(dir, 'theme', 'templates', 'single-games.html'), '<p>unreleased</p>')
      const put = vi.fn().mockResolvedValue(child)
      const cmd = makeCommand(put)
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue({
        ...child,
        templates: [{html: '<p>live</p>', slug: 'archive-games'}, {html: '<p>gone</p>', slug: 'old'}],
      })
      exclude()

      await cmd.run()

      expect(put.mock.calls[0]?.[1]).toMatchObject({
        templates: [
          {html: '<p/>', slug: 'single'},
          {html: '<p>live</p>', slug: 'archive-games'},
        ],
      })
    })

    it('leaves held-back templates out of the dry run changes', async () => {
      writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<p/>')
      const cmd = makeCommand(vi.fn())
      cmd.dryRun = true
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue({
        ...child,
        templates: [{html: '<p>live</p>', slug: 'archive-games'}, {html: '<p/>', slug: 'single'}],
      })
      exclude()

      const result = (await cmd.run()) as {changes: {templates: unknown[]}}

      expect(result.changes.templates).toEqual([{id: 'single', status: 'unchanged'}])
    })
  })

  it('sends the bundled CSS with the templates, and warns about a block the site does not know', async () => {
    mkdirSync(join(dir, 'theme', 'css'), {recursive: true})
    mkdirSync(join(dir, 'theme', 'blocks', 'core'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'css', 'style.css'), '.c-card { padding: 1rem; }')
    writeFileSync(join(dir, 'theme', 'blocks', 'core', 'buton.css'), '.wp-block-button { color: red; }')
    const put = vi.fn().mockResolvedValue({...child, unknownBlocks: ['core/buton']})
    const cmd = makeCommand(put)

    const result = await cmd.run()

    expect(put).toHaveBeenCalledWith(
      'loopress/v1/child-theme',
      expect.objectContaining({blocks: [{css: expect.stringContaining('color:red'), name: 'core/buton'}], style: expect.stringContaining('.c-card{padding:1rem}')}),
      {retry: {limit: 0}},
    )
    expect(cmd.warn).toHaveBeenCalledWith(expect.stringContaining('core/buton'))
    expect(result).toMatchObject({blockStyles: ['core/buton'], unknownBlocks: ['core/buton']})
  })

  it('warns when the child is not active and when the Site Editor still overrides a file', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<p/>')
    const cmd = makeCommand(vi.fn().mockResolvedValue({...child, active: false, customized: ['templates/single']}))

    await cmd.run()

    expect(cmd.warn).toHaveBeenCalledWith(expect.stringContaining('is not the active theme'))
    expect(cmd.warn).toHaveBeenCalledWith(expect.stringContaining('templates/single'))
  })

  describe('activateChildTheme', () => {
    const inactive = {...child, active: false}

    it('activates the child after writing it when loopress.json asks for it', async () => {
      const cmd = makeCommand(vi.fn().mockResolvedValue(inactive))
      const post = vi.fn().mockResolvedValue({active: 'twentytwentyfive-loopress', changed: true, previous: 'twentytwentyfive'})
      cmd.wpClient.post = post
      cmd.localConfig.activateChildTheme = true

      const result = await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/theme/activate', {stylesheet: 'twentytwentyfive-loopress'})
      expect(result).toMatchObject({active: true})
      expect(cmd.warn).not.toHaveBeenCalledWith(expect.stringContaining('is not the active theme'))
    })

    it('leaves the active theme alone without it', async () => {
      const cmd = makeCommand(vi.fn().mockResolvedValue(inactive))
      const post = vi.fn().mockResolvedValue({})
      cmd.wpClient.post = post

      const result = await cmd.run()

      // Only the rollback snapshot goes out, never the activation.
      expect(post.mock.calls.map(([path]: unknown[]) => path)).toEqual(['loopress/v1/snapshots'])
      expect(result).toMatchObject({active: false})
    })

    it('says on a dry run that it would activate the child', async () => {
      const cmd = makeCommand()
      ;(cmd.wpClient as unknown as {get: unknown}).get = vi.fn().mockResolvedValue(child)
      cmd.dryRun = true
      cmd.localConfig.activateChildTheme = true
      stubCapabilities(cmd)

      await cmd.run()

      expect((cmd as unknown as {logSpy: ReturnType<typeof vi.fn>}).logSpy).toHaveBeenCalledWith('[dry-run] Would activate twentytwentyfive-loopress.')
    })
  })

  it('refuses with nothing to push when the project has no template, part or CSS directory', async () => {
    rmSync(join(dir, 'theme'), {force: true, recursive: true})
    const put = vi.fn()

    await expect(makeCommand(put).run()).rejects.toThrow(/Nothing to push: no \S+theme[/\\]templates, \S+theme[/\\]parts, \S+theme[/\\]css or \S+theme[/\\]blocks directory\./u)
    expect(put).not.toHaveBeenCalled()
  })

  it('refuses with nothing to push even when activateChildTheme is set', async () => {
    rmSync(join(dir, 'theme'), {force: true, recursive: true})
    const put = vi.fn()
    const cmd = makeCommand(put)
    cmd.localConfig.activateChildTheme = true

    await expect(cmd.run()).rejects.toThrow('Nothing to push')
    expect(put).not.toHaveBeenCalled()
  })

  it('refuses the whole push before any network call when a file is invalid', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<!-- wp:template-part {"slug":"header","theme":"twentytwentyfive"} /-->')
    const put = vi.fn()

    await expect(makeCommand(put).run()).rejects.toThrow('"theme" attribute')
    expect(put).not.toHaveBeenCalled()
  })

  it('writes nothing on a dry run, and says what each file would become on the site', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<p/>')
    writeFileSync(join(dir, 'theme', 'templates', 'page.html'), '<p>new</p>')
    const put = vi.fn()
    const cmd = makeCommand(put)
    cmd.dryRun = true
    ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue({
      customized: [],
      parts: [{area: 'header', html: 'x', slug: 'header', title: 'Header'}],
      templates: [{html: '<p/>', slug: 'single'}, {html: '<p>old</p>', slug: 'page'}],
    })

    expect(await cmd.run()).toEqual({
      blockStyles: [],
      // A plugin that doesn't report its CSS: nothing to say about a project without any either.
      changes: {
        css: [],
        parts: [{id: 'header', status: 'removed'}],
        templates: [
          {id: 'page', status: 'changed'},
          {id: 'single', status: 'unchanged'},
        ],
      },
      parts: [],
      status: 'dry-run',
      templates: ['page', 'single'],
    })
    expect(put).not.toHaveBeenCalled()
  })

  it('compares each CSS file with the hash the site reports for what was pushed', async () => {
    mkdirSync(join(dir, 'theme', 'css'), {recursive: true})
    mkdirSync(join(dir, 'theme', 'blocks', 'core'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'css', 'style.css'), '.c-card{padding:1rem}')
    writeFileSync(join(dir, 'theme', 'blocks', 'core', 'button.css'), '.a{color:red}')
    const put = vi.fn().mockResolvedValue(child)
    await makeCommand(put).run()
    const sent = put.mock.calls[0]?.[1] as {style: string}

    const cmd = makeCommand(put)
    cmd.dryRun = true
    const css = {'blocks/core/button.css': 'stale', 'blocks/core/quote.css': 'x', 'style.css': sha256(sent.style)}
    ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue({...child, css})

    expect(((await cmd.run()) as {changes: unknown}).changes).toEqual({
      css: [
        {id: 'blocks/core/button.css', status: 'changed'},
        {id: 'blocks/core/quote.css', status: 'removed'},
        {id: 'style.css', status: 'unchanged'},
      ],
      parts: [],
      templates: [],
    })

    // An older plugin reports no CSS: the files are listed, their status unknown.
    ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue(child)
    expect(((await cmd.run()) as {changes: {css: unknown}}).changes.css).toEqual([
      {id: 'blocks/core/button.css', status: 'unknown'},
      {id: 'style.css', status: 'unknown'},
    ])
  })

  const lines = (cmd: PushInternals): string[] => (cmd as unknown as {logSpy: ReturnType<typeof vi.fn>}).logSpy.mock.calls.map(([line]) => line as string)

  it('logs what it found and wrote, without warnings when nothing needs one', async () => {
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<p/>')
    writeFileSync(join(dir, 'theme', 'templates', 'page.html'), '<p/>')
    const cmd = makeCommand(vi.fn().mockResolvedValue({...child, unknownBlocks: undefined}))

    const result = await cmd.run()

    expect(lines(cmd)).toEqual([
      'Pushing templates and parts to https://example.com',
      `Templates path: ${join(dir, 'theme', 'templates')}, parts path: ${join(dir, 'theme', 'parts')}`,
      'Found 2 templates, 0 parts, no global stylesheet and 0 block stylesheets',
      'Child theme twentytwentyfive-loopress written.',
    ])
    expect(cmd.warn).not.toHaveBeenCalled()
    expect(result).toMatchObject({unknownBlocks: []})
  })

  it('counts a global stylesheet and one of each', async () => {
    mkdirSync(join(dir, 'theme', 'css'), {recursive: true})
    mkdirSync(join(dir, 'theme', 'blocks', 'core'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'css', 'style.css'), '.a{color:red}')
    writeFileSync(join(dir, 'theme', 'blocks', 'core', 'button.css'), '.b{color:red}')
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<p/>')
    writeFileSync(join(dir, 'theme', 'parts', 'header.html'), '<p/>')
    const cmd = makeCommand()

    await cmd.run()

    expect(lines(cmd)).toContain('Found 1 template, 1 part, a global stylesheet and 1 block stylesheet')
  })

  it('words each warning in full', async () => {
    const cmd = makeCommand(vi.fn().mockResolvedValue({...child, active: false, customized: ['templates/single', 'parts/header'], unknownBlocks: ['core/buton']}))

    await cmd.run()

    expect(cmd.warn.mock.calls.map(([line]: unknown[]) => line)).toEqual([
      'twentytwentyfive-loopress is not the active theme, so nothing changed on the site yet. Run `lps theme activate`, or set "activateChildTheme": true in loopress.json.',
      'Edited in the Site Editor, their database copy still wins over the pushed file: templates/single, parts/header. Clear their customizations in Appearance > Editor to use the pushed version.',
      'No block registered on this site under these names, their CSS will never load: core/buton. Check the file name in theme/blocks/, or activate the plugin that provides the block.',
    ])
  })

  it('refuses the push over a CSS problem', async () => {
    mkdirSync(join(dir, 'theme', 'css'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'css', 'main.css'), '.a{}')
    const put = vi.fn()

    await expect(makeCommand(put).run()).rejects.toThrow('has CSS files but no style.css')
    expect(put).not.toHaveBeenCalled()
  })

  it('logs each previewed change with its folder on a dry run', async () => {
    mkdirSync(join(dir, 'theme', 'css'), {recursive: true})
    writeFileSync(join(dir, 'theme', 'css', 'style.css'), '.a{color:red}')
    writeFileSync(join(dir, 'theme', 'templates', 'single.html'), '<p/>')
    writeFileSync(join(dir, 'theme', 'parts', 'header.html'), '<p/>')
    const cmd = makeCommand(vi.fn())
    cmd.dryRun = true
    ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue(child)

    await cmd.run()

    expect(lines(cmd).slice(-3)).toEqual(['[dry-run] created: templates/single', '[dry-run] created: parts/header', '[dry-run] unknown: css/style.css'])
  })

  it('says the site would refuse the push when the child theme cannot be read on a dry run', async () => {
    const cmd = makeCommand(vi.fn())
    cmd.dryRun = true
    ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockRejectedValue(new Error('No active block theme'))

    await expect(cmd.run()).rejects.toThrow('The site would refuse this push: No active block theme')
  })
})
