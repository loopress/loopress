import {describe, expect, it, vi} from 'vitest'

import {
  activateTheme,
  CAPABILITIES_ENDPOINT,
  commandNeedsCapabilities,
  commandResourceKind,
  getCapabilities,
  integrationFix,
  minorVersion,
  missingForCommand,
  missingIntegration,
  missingModule,
  type SiteCapabilities,
  siteRuntime,
  THEME_ACTIVATE_ENDPOINT,
  unsupportedMessage,
} from '../../../src/adapters/wordpress/capabilities.js'
import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {makeCapabilities, makeLightCapabilities} from '../../helpers/capabilities.js'

function fakeWp(get: () => Promise<unknown>): {get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; wp: WpClient} {
  const fns = {get: vi.fn(get), post: vi.fn(async () => ({active: 'b', changed: true, previous: 'a'}))}
  return {...fns, wp: fns as unknown as WpClient}
}

describe('getCapabilities', () => {
  it('asks the site once per client', async () => {
    const {get, wp} = fakeWp(async () => makeCapabilities())

    await getCapabilities(wp, 'local')
    await getCapabilities(wp, 'local')

    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('loopress/v1/capabilities')
  })

  it('asks again after a failed lookup', async () => {
    const {get, wp} = fakeWp(async () => makeCapabilities())
    get.mockRejectedValueOnce(new Error('timeout'))
    await expect(getCapabilities(wp, 'x')).rejects.toThrow('timeout')
    await getCapabilities(wp, 'x')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('asks to activate or update a plugin that does not answer the endpoint', async () => {
    const {wp} = fakeWp(async () => {
      throw new Error('Endpoint not found (404).', {cause: {response: {statusCode: 404}}})
    })

    await expect(getCapabilities(wp, 'staging')).rejects.toThrow('The Loopress plugin on staging is not active, or is too old for this CLI. Activate or update it, then try again.')
  })

  it('keeps the 404 as the cause of the too-old error', async () => {
    const notFound = new Error('Endpoint not found (404).', {cause: {response: {statusCode: 404}}})
    const {wp} = fakeWp(async () => {
      throw notFound
    })

    await expect(getCapabilities(wp, 'staging')).rejects.toHaveProperty('cause', notFound)
  })

  it('asks to update a plugin whose capabilities predate the resources field', async () => {
    const {wp} = fakeWp(async () => ({edition: 'full', integrations: {acf: false, form: false}}))

    await expect(getCapabilities(wp, 'staging')).rejects.toThrow('The Loopress plugin on staging is too old for this CLI.')
  })

  it('reads `modules` from a plugin that does not send `resources` yet', async () => {
    const {wp} = fakeWp(async () => ({edition: 'full', integrations: {acf: false, form: false}, modules: ['acf', 'dependencies']}))

    expect((await getCapabilities(wp, 'staging')).resources).toEqual(['acf', 'dependencies'])
  })

  it('passes any other failure through', async () => {
    const {wp} = fakeWp(async () => {
      throw new Error('Authentication failed (401).')
    })

    await expect(getCapabilities(wp, 'staging')).rejects.toThrow('Authentication failed (401).')
  })

  it('asks again after a theme activation', async () => {
    const {get, post, wp} = fakeWp(async () => makeCapabilities())
    await getCapabilities(wp, 'local')

    await activateTheme(wp, 'b')
    await getCapabilities(wp, 'local')

    expect(post).toHaveBeenCalledWith('loopress/v1/theme/activate', {stylesheet: 'b'})
    expect(get).toHaveBeenCalledTimes(2)
  })
})

describe('missingIntegration', () => {
  it('is undefined when the site has what the resource needs, or the resource needs nothing', () => {
    for (const kind of ['acf', 'form', 'snippet', 'theme-style', 'cpt'] as const) {
      expect(missingIntegration(kind, makeCapabilities())).toBeUndefined()
    }
  })

  it('names the ACF version loaded when it is too old for Loopress', () => {
    const old = makeCapabilities({integrations: {acf: false, acfVersion: '6.0.7'}})
    const missing = missingIntegration('acf', old)

    expect(missing).toEqual({fix: 'Update ACF to 6.1 or later', plugins: ['advanced-custom-fields', 'secure-custom-fields'], reason: 'ACF 6.1 or later is required, the site runs 6.0.7'})
    expect(missing && integrationFix(missing, ['advanced-custom-fields'])).toBe('Update ACF to 6.1 or later')
  })

  it('counts a declared Secure Custom Fields as an ACF provider', () => {
    const missing = missingIntegration('acf', makeCapabilities({integrations: {acf: false, acfVersion: null}}))

    expect(missing?.plugins).toContain('secure-custom-fields')
    expect(missing && integrationFix(missing, ['secure-custom-fields'])).toContain('The project declares secure-custom-fields')
  })

  it('names the plugins that would provide a missing integration', () => {
    const none = makeCapabilities({integrations: {acf: false, form: false, snippets: false}})

    expect(missingIntegration('acf', none)).toEqual({plugins: ['advanced-custom-fields', 'secure-custom-fields'], reason: 'ACF is not active'})
    expect(missingIntegration('form', none)).toEqual({plugins: ['wpforms-lite'], reason: 'no supported form plugin is active'})
    expect(missingIntegration('acf', makeCapabilities({integrations: {acf: false, acfVersion: null}}))).toEqual({plugins: ['advanced-custom-fields', 'secure-custom-fields'], reason: 'ACF is not active'})
    expect(missingIntegration('snippet', none)).toEqual({
      plugins: ['code-snippets', 'insert-headers-and-footers'],
      reason: 'no supported snippet plugin is active',
    })
  })

  it('sends a Light site to Full for snippets and the other Full-only features', () => {
    const light = makeLightCapabilities()
    expect(missingIntegration('snippet', light)).toEqual({fix: 'Install Loopress Full', needsFull: true, reason: 'snippets need Loopress Full'})
    expect(missingIntegration('route', light)?.reason).toBe('REST routes need Loopress Full')
    expect(missingIntegration('hook', light)?.reason).toBe('hooks need Loopress Full')
    expect(missingIntegration('page', light)?.reason).toBe('pages need Loopress Full')
    expect(missingIntegration('pattern', light)?.reason).toBe('block patterns need Loopress Full')
    expect(missingIntegration('template', light)?.reason).toBe('templates and parts need Loopress Full')
    expect(missingIntegration('menu', light)).toBeUndefined()
  })

  it('lets Full through for its own features', () => {
    expect(missingIntegration('route', makeCapabilities())).toBeUndefined()
    expect(missingModule('dependencies', 'plugins', makeCapabilities())).toBeUndefined()
    expect(missingModule('dependencies', 'plugins', makeLightCapabilities())?.needsFull).toBe(true)
  })

  it.each(['template', 'part', 'css', 'blockCss'] as const)('refuses the %s files on a classic theme, after the Full check', (kind) => {
    const classic = {active: 'astra', isBlock: false}

    expect(missingIntegration(kind, makeCapabilities({theme: classic}))).toEqual({reason: 'the active theme "astra" is a classic theme'})
    expect(missingIntegration(kind, makeLightCapabilities({theme: classic}))?.needsFull).toBe(true)
    expect(missingIntegration(kind, makeCapabilities())).toBeUndefined()
  })

  it('refuses Global Styles on a classic theme', () => {
    expect(missingIntegration('theme-style', makeCapabilities({theme: {active: 'astra', isBlock: false}}))).toEqual({
      reason: 'the active theme "astra" is a classic theme',
    })
  })
})

describe('integrationFix', () => {
  const snippets = {plugins: ['code-snippets', 'insert-headers-and-footers'], reason: 'no supported snippet plugin is active'}

  it('gives the commands that add the plugin', () => {
    expect(integrationFix(snippets, [])).toBe(
      'Add code-snippets (or insert-headers-and-footers) to the project: `lps plugin add code-snippets`, then `lps plugin push`',
    )
  })

  it('asks to activate a plugin the project already declares', () => {
    expect(integrationFix(snippets, ['insert-headers-and-footers'])).toBe(
      'The project declares insert-headers-and-footers: remove its "active": false from loopress.json if it has one, then run `lps plugin push`',
    )
  })

  it('gives the fixed remedy, or nothing when there is none', () => {
    expect(integrationFix({fix: 'Install Loopress Full', reason: 'x'}, [])).toBe('Install Loopress Full')
    expect(integrationFix({reason: 'classic theme'}, [])).toBeUndefined()
  })
})

describe('missingForCommand', () => {
  it.each(['composer:push', 'app:list', 'plugin:push', 'theme:child:list', 'theme:child:push'])('refuses %s on Light, asking for Full', (id) => {
    expect(missingForCommand(id, makeLightCapabilities())?.needsFull).toBe(true)
    expect(commandNeedsCapabilities(id)).toBe(true)
  })

  it('lets those commands run on Full', () => {
    expect(missingForCommand('composer:push', makeCapabilities())).toBeUndefined()
    expect(missingForCommand('app:list', makeCapabilities())).toBeUndefined()
  })

  it('keeps the per-resource commands and ignores the others', () => {
    expect(missingForCommand('hook:push', makeLightCapabilities())?.needsFull).toBe(true)
    expect(missingForCommand('plugin:status', makeLightCapabilities())).toBeUndefined()
    expect(commandNeedsCapabilities('plugin:status')).toBe(false)
  })
})

describe('capabilities, exact outputs', () => {
  const caps = (overrides: Partial<SiteCapabilities> = {}): SiteCapabilities => ({
    edition: 'full',
    environmentType: 'local',
    integrations: {acf: true, form: true, snippets: true},
    resources: ['api', 'apps', 'blocks', 'dependencies', 'hooks', 'pages', 'snippets'],
    theme: {active: 'twentytwentyfive', isBlock: true, template: 'twentytwentyfive'},
    version: '1',
    ...overrides,
  })
  const light = caps({integrations: {acf: false, form: false}, resources: []})

  it('says what each kind needs, kind by kind', () => {
    const kinds = ['acf', 'route', 'block', 'blockCss', 'css', 'form', 'hook', 'page', 'part', 'pattern', 'snippet', 'template', 'theme-style', 'cpt', 'option'] as const
    expect(Object.fromEntries(kinds.map((kind) => [kind, missingIntegration(kind, light)]))).toEqual({
      acf: {plugins: ['advanced-custom-fields', 'secure-custom-fields'], reason: 'ACF is not active'},
      blockCss: {fix: 'Install Loopress Full', needsFull: true, reason: 'templates and parts need Loopress Full'},
      block: {fix: 'Install Loopress Full', needsFull: true, reason: 'dynamic blocks need Loopress Full'},
      cpt: undefined,
      css: {fix: 'Install Loopress Full', needsFull: true, reason: 'templates and parts need Loopress Full'},
      form: {plugins: ['wpforms-lite'], reason: 'no supported form plugin is active'},
      hook: {fix: 'Install Loopress Full', needsFull: true, reason: 'hooks need Loopress Full'},
      option: undefined,
      page: {fix: 'Install Loopress Full', needsFull: true, reason: 'pages need Loopress Full'},
      part: {fix: 'Install Loopress Full', needsFull: true, reason: 'templates and parts need Loopress Full'},
      pattern: {fix: 'Install Loopress Full', needsFull: true, reason: 'block patterns need Loopress Full'},
      route: {fix: 'Install Loopress Full', needsFull: true, reason: 'REST routes need Loopress Full'},
      snippet: {fix: 'Install Loopress Full', needsFull: true, reason: 'snippets need Loopress Full'},
      template: {fix: 'Install Loopress Full', needsFull: true, reason: 'templates and parts need Loopress Full'},
      'theme-style': undefined,
    })
    expect(missingIntegration('snippet', caps({integrations: {acf: true, form: true, snippets: false}}))).toEqual({
      plugins: ['code-snippets', 'insert-headers-and-footers'],
      reason: 'no supported snippet plugin is active',
    })
    expect(missingIntegration('snippet', caps({integrations: {acf: true, form: true}}))?.reason).toBe('no supported snippet plugin is active')
    expect(missingIntegration('theme-style', caps({theme: {active: 'astra', isBlock: false, template: 'astra'}}))).toEqual({reason: 'the active theme "astra" is a classic theme'})
    for (const kind of ['acf', 'route', 'block', 'form', 'hook', 'page', 'snippet', 'theme-style'] as const) expect(missingIntegration(kind, caps())).toBeUndefined()
  })

  it('maps each command to the resource kind it acts on', () => {
    expect(commandResourceKind('hook:push')).toBe('hook')
    expect(commandResourceKind('scf:pull')).toBe('acf')
    expect(commandResourceKind('acf:list')).toBe('acf')
    expect(commandResourceKind('block:rm')).toBe('block')
    expect(commandResourceKind('form:push')).toBe('form')
    expect(commandResourceKind('page:push')).toBe('page')
    expect(commandResourceKind('pattern:push')).toBe('pattern')
    expect(commandResourceKind('route:push')).toBe('route')
    expect(commandResourceKind('snippet:push')).toBe('snippet')
    expect(commandResourceKind('hook:publish')).toBeUndefined()
    expect(commandResourceKind('hook')).toBeUndefined()
    expect(commandResourceKind(':push')).toBeUndefined()
    expect(commandResourceKind('cpt:push')).toBeUndefined()
    expect(commandResourceKind(undefined)).toBeUndefined()
  })

  it('knows which commands need the capabilities, and which module each needs', () => {
    for (const id of ['hook:push', 'app:list', 'composer:push', 'plugin:push', 'theme:child:diff', 'theme:child:list', 'theme:child:push', 'theme:child:rollback']) {
      expect(commandNeedsCapabilities(id)).toBe(true)
      expect(missingForCommand(id, light)?.needsFull ?? id.startsWith('hook')).toBe(true)
    }

    expect(commandNeedsCapabilities('cpt:push')).toBe(false)
    expect(commandNeedsCapabilities(undefined)).toBe(false)
    expect(missingForCommand('app:list', light)?.reason).toBe('apps need Loopress Full')
    expect(missingForCommand('composer:push', light)?.reason).toBe('Composer files need Loopress Full')
    expect(missingForCommand('plugin:push', light)?.reason).toBe('Composer files need Loopress Full')
    expect(missingForCommand('theme:child:push', light)?.reason).toBe('templates and parts need Loopress Full')
    expect(missingForCommand('app:list', caps())).toBeUndefined()
    expect(missingForCommand('cpt:push', light)).toBeUndefined()
    expect(missingForCommand(undefined, light)).toBeUndefined()
    expect(missingForCommand('hook:push', light)?.reason).toBe('hooks need Loopress Full')
  })

  it('words the fix for a missing integration', () => {
    expect(integrationFix({plugins: ['a', 'b'], reason: 'r'}, [])).toBe('Add a (or b) to the project: `lps plugin add a`, then `lps plugin push`')
    expect(integrationFix({plugins: ['a', 'b', 'c'], reason: 'r'}, [])).toBe('Add a (or b, c) to the project: `lps plugin add a`, then `lps plugin push`')
    expect(integrationFix({plugins: ['a'], reason: 'r'}, [])).toBe('Add a to the project: `lps plugin add a`, then `lps plugin push`')
    expect(integrationFix({plugins: ['a', 'b'], reason: 'r'}, ['b'])).toBe('The project declares b: remove its "active": false from loopress.json if it has one, then run `lps plugin push`')
    expect(integrationFix({plugins: [], reason: 'r'}, [])).toBeUndefined()
    expect(integrationFix({reason: 'r'}, ['a'])).toBeUndefined()
    expect(integrationFix({fix: 'F', plugins: ['a'], reason: 'r'}, ['a'])).toBe('F')
  })

  it('writes the unsupported message', () => {
    expect(unsupportedMessage({fix: 'Install Loopress Full', reason: 'hooks need Loopress Full'}, 'staging', [])).toBe('Not supported by staging: hooks need Loopress Full. Install Loopress Full.')
    expect(unsupportedMessage({reason: 'the active theme "x" is a classic theme'}, 'prod', [])).toBe('Not supported by prod: the active theme "x" is a classic theme.')
  })

  it('reads the site runtime as minors', () => {
    expect(minorVersion('6.6.2')).toBe('6.6')
    expect(minorVersion('8.4.0-dev')).toBe('8.4')
    expect(minorVersion('10.12.1')).toBe('10.12')
    expect(minorVersion('x6.6')).toBeUndefined()
    expect(minorVersion('6')).toBeUndefined()
    expect(siteRuntime(caps({runtime: {php: '8.1.27', wordpress: '6.6.2'}}))).toEqual({php: '8.1', wordpress: '6.6'})
    expect(siteRuntime(caps({runtime: {php: 'x', wordpress: '6.6.2'}}))).toBeUndefined()
    expect(siteRuntime(caps({runtime: {php: '8.1', wordpress: 'x'}}))).toBeUndefined()
    expect(siteRuntime(caps())).toBeUndefined()
  })

  it('posts the theme activation to its endpoint, and exposes the endpoints', async () => {
    expect(CAPABILITIES_ENDPOINT).toBe('loopress/v1/capabilities')
    expect(THEME_ACTIVATE_ENDPOINT).toBe('loopress/v1/theme/activate')
    const wp = {post: vi.fn().mockResolvedValue({active: 'a', changed: true, previous: 'b'})}
    expect(await activateTheme(wp as never, 'a')).toEqual({active: 'a', changed: true, previous: 'b'})
    expect(wp.post).toHaveBeenCalledWith('loopress/v1/theme/activate', {stylesheet: 'a'})
  })

  it('names the site in the too-old error, and keeps only string resources', async () => {
    const wp = {get: vi.fn().mockResolvedValue({resources: ['api', 3, null, 'pages']})}
    expect((await getCapabilities(wp as never, 'staging')).resources).toEqual(['api', 'pages'])
    const old = {get: vi.fn().mockResolvedValue({})}
    await expect(getCapabilities(old as never, 'staging')).rejects.toThrow('The Loopress plugin on staging is too old for this CLI. Update it, then try again.')
    const nf = {get: vi.fn().mockRejectedValue(new Error('x', {cause: {response: {statusCode: 404}}}))}
    await expect(getCapabilities(nf as never, 'prod')).rejects.toThrow('The Loopress plugin on prod is not active, or is too old for this CLI. Activate or update it, then try again.')
    expect(wp.get).toHaveBeenCalledWith('loopress/v1/capabilities')
  })
})

describe('capability names reported by sites already installed', () => {
  // A `resources` list as a site running today's plugin returns it: the names are the plugin's, not the CLI's kinds.
  const installed = {
    edition: 'full',
    environmentType: 'production',
    integrations: {acf: true, acfVersion: '6.3.1', form: true, snippets: true},
    resources: ['acf', 'api', 'apps', 'blocks', 'content', 'dependencies', 'form', 'hooks', 'menu', 'options', 'pages', 'post-types', 'snippets', 'themes'],
    theme: {active: 'twentytwentyfive', isBlock: true, template: 'twentytwentyfive'},
    version: '2026.10.0',
  } as unknown as SiteCapabilities

  it('still supports every resource', () => {
    for (const kind of ['acf', 'route', 'block', 'blockCss', 'css', 'form', 'hook', 'page', 'part', 'pattern', 'snippet', 'template', 'theme-style', 'option', 'app'] as const) {
      expect(missingIntegration(kind, installed)).toBeUndefined()
    }

    expect(missingModule('apps', 'apps', installed)).toBeUndefined()
  })
})
