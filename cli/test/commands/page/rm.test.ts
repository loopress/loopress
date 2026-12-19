import {confirm} from '@inquirer/prompts'
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Remove from '../../../src/commands/page/rm.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))
vi.mock('../../../src/adapters/state/snapshot-store.js', async (importOriginal) => ({...(await importOriginal<Record<string, unknown>>()), writeSnapshot: vi.fn().mockResolvedValue('1')}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))

type RemoveInternals = {
  dryRun: boolean
  localConfig: {rootDir: string}
  siteConfig: EnvironmentConfig
  wpClient: {delete: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn>}
  yes: boolean
}

const page = {fullWidth: false, hideTitle: false, html: '<p>x</p>', link: 'https://staging.acme.com/about/', references: [] as string[], slug: 'about', status: 'publish', template: '', title: 'About us'}

function makeCmd(argv: string[], dir: string, opts: {dryRun?: boolean; env?: EnvironmentConfig; yes?: boolean} = {}) {
  const cmd = new Remove(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const internals = cmd as unknown as RemoveInternals
  internals.dryRun = opts.dryRun ?? false
  internals.localConfig = {rootDir: dir}
  internals.yes = opts.yes ?? false
  internals.siteConfig = opts.env ?? makeEnv('staging', 'https://staging.acme.com')
  const del = vi.fn().mockResolvedValue({})
  const get = vi.fn().mockImplementation(async (endpoint: string) => (endpoint.endsWith('/about') ? page : [page]))
  internals.wpClient = {delete: del, get}
  return {cmd, del, get, logs}
}

describe('page rm', () => {
  let dir: string

  beforeEach(() => {
    interactive.value = false
    vi.mocked(confirm).mockReset()
    dir = mkdtempSync(join(tmpdir(), 'lps-page-rm-'))
    mkdirSync(join(dir, 'pages'))
    writeFileSync(join(dir, 'pages', 'about.html'), '<p>x</p>')
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('touches nothing on a dry run', async () => {
    const {cmd, del} = makeCmd(['about'], dir, {dryRun: true})

    expect(await cmd.run()).toEqual({removed: false, slug: 'about', status: 'dry-run'})
    expect(del).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'pages', 'about.html'))).toBe(true)
  })

  it('shows the title and URL, asks to confirm, trashes the page and deletes the file', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(true)
    const {cmd, del, logs} = makeCmd(['about'], dir)

    expect(await cmd.run()).toEqual({removed: true, slug: 'about', status: 'success'})

    expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('"About us" (publish) https://staging.acme.com/about/'))
    expect(del).toHaveBeenCalledWith('loopress/v1/pages/about')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(existsSync(join(dir, 'pages', 'about.html'))).toBe(false)
  })

  it('warns about what still points at the page without refusing', async () => {
    const {cmd, get, logs} = makeCmd(['about'], dir, {yes: true})
    get.mockImplementation(async (endpoint: string) => (endpoint.endsWith('/about') ? {...page, references: ['it is the site front page (Settings > Reading)']} : [page]))

    await cmd.run()

    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('it is the site front page'))
  })

  it('refuses a production removal without a terminal or --yes', async () => {
    const {cmd, del} = makeCmd(['about'], dir, {env: makeEnv('production', 'https://acme.com')})

    await expect(cmd.run()).rejects.toThrow('production')
    expect(del).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'pages', 'about.html'))).toBe(true)
  })

  it('removes on production once the prompt is answered', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValue(true)
    const {cmd, del} = makeCmd(['about'], dir, {env: makeEnv('production', 'https://acme.com')})

    expect(await cmd.run()).toMatchObject({status: 'success'})
    expect(del).toHaveBeenCalledTimes(1)
  })

  it('aborts when the confirmation is declined, keeping the file', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValueOnce(false)
    const {cmd, del} = makeCmd(['about'], dir)

    expect(await cmd.run()).toEqual({removed: false, slug: 'about', status: 'aborted'})
    expect(del).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'pages', 'about.html'))).toBe(true)
  })

  it('refuses a page Loopress does not manage, before any prompt or deletion', async () => {
    const {cmd, del, get} = makeCmd(['about'], dir, {yes: true})
    get.mockRejectedValue(new Error('Not Found', {cause: {response: {body: JSON.stringify({error: 'Page not found'}), statusCode: 404}}}))

    await expect(cmd.run()).rejects.toThrow('not managed by Loopress')
    expect(del).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'pages', 'about.html'))).toBe(true)
  })

  it('keeps the file when the site call fails', async () => {
    const {cmd, del} = makeCmd(['about'], dir, {yes: true})
    del.mockRejectedValue(new Error('boom'))

    await expect(cmd.run()).rejects.toThrow('boom')
    expect(existsSync(join(dir, 'pages', 'about.html'))).toBe(true)
  })

  it('rejects a slug that is not a page slug', async () => {
    const {cmd} = makeCmd(['../etc'], dir)

    await expect(cmd.run()).rejects.toThrow('not a page slug')
  })
})
