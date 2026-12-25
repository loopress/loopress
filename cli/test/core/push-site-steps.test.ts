import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type SiteCapabilities} from '../../src/adapters/wordpress/capabilities.js'
import {blockerLines, siteSteps, type Skip, unsupportedLine} from '../../src/core/push-site-steps.js'
import {makeCapabilities, makeLightCapabilities} from '../helpers/capabilities.js'

type Options = Parameters<typeof siteSteps>[0]

const NOTHING = {acf: false, form: false, snippets: false}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lps-site-steps-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
})

afterEach(() => {
  rmSync(dir, {force: true, recursive: true})
})

function plan(capabilities: SiteCapabilities, options: Partial<Options> = {}) {
  const skips = new Map<string, Skip>()
  const steps = siteSteps({capabilities, config: {}, dryRun: false, hasComposerJson: true, pluginPushSelected: true, skips, ...options})
  const missing = (commandId: string) => steps.find((step) => step.commandId === commandId)?.missing
  return {missing, skips: Object.fromEntries(skips)}
}

describe('siteSteps, on a site that takes plugins', () => {
  const site = makeCapabilities({integrations: NOTHING})
  const pin = {active: true, version: '6.4'}

  it('misses nothing on a site that has everything', () => {
    const {missing} = plan(makeCapabilities(), {config: {plugins: {akismet: pin}}})

    expect(['plugin:push', 'acf:push', 'form:push', 'snippet:push', 'hook:push'].map((id) => missing(id))).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it('counts on the plugins the project activates, whichever of the alternatives it declares', () => {
    const {missing, skips} = plan(site, {config: {plugins: {'code-snippets': {active: false, version: '3.6'}, 'secure-custom-fields': pin}}})

    expect(missing('acf:push')).toBeUndefined()
    expect(missing('form:push')).toEqual({plugins: ['wpforms-lite'], reason: 'no supported form plugin is active'})
    // Declared, not activated.
    expect(missing('snippet:push')).toMatchObject({reason: 'no supported snippet plugin is active'})
    expect(skips).toEqual({})
  })

  it('does not count on them when the plugin step is left out', () => {
    expect(plan(site, {config: {plugins: {'secure-custom-fields': pin}}, pluginPushSelected: false}).missing('acf:push')).toMatchObject({reason: 'ACF is not active'})
  })

  it('skips an unused step only where nothing else would tell: the plugin and Composer steps are always run', () => {
    const steps = siteSteps({capabilities: site, config: {}, dryRun: false, hasComposerJson: true, pluginPushSelected: true, skips: new Map()})

    expect(steps.filter(({skipUnused}) => !skipUnused).map(({commandId}) => commandId)).toEqual(['plugin:push', 'composer:push'])
  })

  it('names what a dry run cannot preview yet', () => {
    expect(plan(site, {config: {plugins: {'secure-custom-fields': pin}}, dryRun: true}).skips).toEqual({
      'acf:push': {note: 'ACF is not active until this push activates it, skipped', status: 'skipped'},
    })
  })

  it('skips the plugin and Composer steps of a project with neither', () => {
    const notConfigured = {note: 'not configured, skipped', status: 'skipped'}

    expect(plan(site, {hasComposerJson: false}).skips).toEqual({'composer:push': notConfigured, 'plugin:push': notConfigured})
  })

  it('takes a missing Loopress module for what it is, no plugin provides it', () => {
    const {resources} = makeCapabilities()
    const capabilities = makeCapabilities({integrations: NOTHING, resources: resources.filter((name) => name !== 'snippets')})

    expect(plan(capabilities).missing('snippet:push')).toEqual({fix: 'Install Loopress Full', needsFull: true, reason: 'snippets need Loopress Full'})
  })

  it('knows a template-only project uses the child theme', () => {
    mkdirSync(join(dir, 'theme/templates'), {recursive: true})
    writeFileSync(join(dir, 'theme/templates/index.html'), '<p>Hi</p>')
    const steps = siteSteps({capabilities: site, config: {}, dryRun: false, hasComposerJson: true, pluginPushSelected: true, skips: new Map()})

    expect(steps.filter(({used}) => used).map(({commandId}) => commandId)).toEqual(['composer:push', 'theme:child:push'])
  })
})

describe('siteSteps, on Loopress Light', () => {
  const light = (integrations: Record<string, unknown>): SiteCapabilities => makeLightCapabilities({integrations})

  it('says what to do in wp-admin, a declared plugin included', () => {
    const {missing} = plan(light(NOTHING), {config: {plugins: {'advanced-custom-fields': {active: true, version: '6.4'}}}})

    expect(missing('acf:push')?.fix).toBe('Install and activate advanced-custom-fields (or secure-custom-fields) in wp-admin, Loopress Light does not push plugins')
    expect(missing('form:push')?.fix).toBe('Install and activate wpforms-lite in wp-admin, Loopress Light does not push plugins')
  })

  it('keeps the fix a missing integration already has', () => {
    expect(plan(light({acf: false, acfVersion: '5.9'})).missing('acf:push')?.fix).toBe('Update ACF to 6.1 or later')
  })
})

it('blockerLines names only what the project uses and the site cannot hold', () => {
  const missing = {fix: 'Install Loopress Full', reason: 'hooks need Loopress Full'}
  const step = {commandId: 'hook:push', skipUnused: true}

  expect(blockerLines([{...step, missing, used: true}, {...step, missing, used: false}, {...step, missing: undefined, used: true}], 'https://acme.com', [])).toEqual([
    'hooks: hooks need Loopress Full on https://acme.com. Install Loopress Full.',
  ])
})

describe('unsupportedLine', () => {
  it('names the resources, why and how to fix it', () => {
    expect(unsupportedLine('hook:push', {fix: 'Install Loopress Full', reason: 'hooks need Loopress Full'}, 'https://acme.com', [])).toBe('hooks: hooks need Loopress Full on https://acme.com. Install Loopress Full.')
  })

  it('stops at the reason when nothing can be done', () => {
    expect(unsupportedLine('acf:push', {reason: 'the active theme is a classic theme'}, 'https://acme.com', [])).toBe('ACF: the active theme is a classic theme on https://acme.com.')
  })
})
