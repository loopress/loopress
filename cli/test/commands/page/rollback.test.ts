import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import Rollback from '../../../src/commands/page/rollback.js'
import {type LoopressCommand} from '../../../src/core/base.js'
import {type CommandClass} from '../../../src/core/php-files-command.js'
import {type RollbackResult} from '../../../src/core/rollback-command.js'
import {fakeOclifConfig, resetFakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => false}))

const ConcreteRollback = Rollback as unknown as CommandClass<Omit<LoopressCommand, 'run'> & {run(): Promise<RollbackResult>}>

const page = (slug: string, overrides: Record<string, unknown> = {}) => ({fullWidth: false, hideTitle: false, html: `<p>${slug}</p>`, link: '', slug, status: 'publish', template: '', title: slug, ...overrides})

describe('page rollback', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'lps-page-rollback-test-'))
    resetFakeOclifConfig()
  })

  afterEach(() => {
    rmSync(rootDir, {force: true, recursive: true})
  })

  it('writes back each page the push changed, header included, and warns about the one it created', async () => {
    await writeSnapshot({
      afterState: new Map([
        ['about', {html: '<p>new</p>', status: 'publish', title: 'about'}],
        ['contact', {html: '<p>contact</p>', status: 'publish', title: 'contact'}],
      ]),
      beforeState: new Map([['about', {fullWidth: true, html: '<p>old</p>', status: 'draft', title: 'about'}]]),
      environment: 'staging',
      resource: 'page',
      rootDir,
    })
    const get = vi.fn().mockResolvedValue([page('about', {html: '<p>new</p>'}), page('contact')])
    const put = vi.fn().mockResolvedValue({})
    const warn = vi.fn()
    const cmd = new ConcreteRollback([], fakeOclifConfig)
    silenceLogs(cmd)
    Object.assign(cmd, {dryRun: false, localConfig: {rootDir}, siteConfig: makeEnv('staging'), warn, wpClient: {get, put}, yes: false})

    const result = await cmd.run()

    expect(result.status).toBe('success')
    expect(put).toHaveBeenCalledTimes(1)
    expect(put).toHaveBeenCalledWith('loopress/v1/pages', {
      adopt: true,
      fullWidth: true,
      hideTitle: false,
      html: '<p>old</p>',
      restore: true,
      slug: 'about',
      status: 'draft',
      template: '',
      title: 'about',
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('will NOT be removed (contact)'))
    expect(fakeOclifConfig.runCommand).not.toHaveBeenCalled()
  })

  // A push blanks the pages it writes only: the snapshot can hold the post_content of another.
  it('reads an unchanged post_content of another page as no outside change', async () => {
    const other = {content: 'written in wp-admin', html: '<p>contact</p>', status: 'publish', title: 'contact'}
    const about = {html: '<p>about</p>', status: 'publish', title: 'about'}
    await writeSnapshot({
      afterState: new Map([['about', about], ['contact', other]]),
      beforeState: new Map([['about', about], ['contact', other]]),
      environment: 'staging',
      resource: 'page',
      rootDir,
    })
    const get = vi.fn().mockResolvedValue([page('about'), page('contact', {content: other.content})])
    const cmd = new ConcreteRollback([], fakeOclifConfig)
    silenceLogs(cmd)
    Object.assign(cmd, {dryRun: false, localConfig: {rootDir}, siteConfig: makeEnv('staging'), wpClient: {get}, yes: false})

    expect((await cmd.run()).status).toBe('no-op')
  })
})
