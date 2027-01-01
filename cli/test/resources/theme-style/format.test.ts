import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'
import {
  activeThemeStylesNote,
  canonicalGlobalStyles,
  getActiveThemeGlobalStyles,
  getUserGlobalStylesId,
  globalStylesEndpoint,
  globalStylesFiles,
  globalStylesSkipNote,
  keepFileForm,
  projectStylesheet,
  themeStylesFileName,
  type WpThemeSupportInfo,
} from '../../../src/resources/theme-style/format.js'
import {answerThemes, makeCapabilities} from '../../helpers/capabilities.js'

function fakeWp(themes: WpThemeSupportInfo[]): WpClient {
  return {
    async get(path: string) {
      return answerThemes(path, themes)
    },
  } as unknown as WpClient
}

const userGlobalStylesLink = (id: number) => ({
  'wp:user-global-styles': [{href: `https://example.com/wp-json/wp/v2/global-styles/${id}`}],
})

describe('theme-styles-format', () => {
  it('builds the theme file name from a stylesheet slug', () => {
    expect(themeStylesFileName('twentytwentyfour')).toBe('twentytwentyfour-global-styles.json')
  })

  it('builds the global styles post endpoint', () => {
    expect(globalStylesEndpoint(42)).toBe('wp/v2/global-styles/42')
  })

  describe('projectStylesheet', () => {
    it('is the parent for the Loopress child', () => {
      expect(projectStylesheet({stylesheet: 'twentytwentyfive-loopress', template: 'twentytwentyfive'})).toBe('twentytwentyfive')
    })

    it('is the stylesheet itself for any other theme, another child theme included', () => {
      expect(projectStylesheet({stylesheet: 'twentytwentyfive', template: 'twentytwentyfive'})).toBe('twentytwentyfive')
      expect(projectStylesheet({stylesheet: 'astra-child', template: 'astra'})).toBe('astra-child')
      expect(projectStylesheet({stylesheet: 'bakery'})).toBe('bakery')
    })
  })

  describe('globalStylesSkipNote with the Loopress child active', () => {
    it('pushes the parent\'s file', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lps-theme-styles-'))
      writeFileSync(join(dir, 'twentytwentyfive-global-styles.json'), '{}')
      const wp = fakeWp([{status: 'active', stylesheet: 'twentytwentyfive-loopress', template: 'twentytwentyfive', theme_supports: {'block-templates': true}}])

      await expect(globalStylesSkipNote(wp, dir, 'push')).resolves.toBeUndefined()
      rmSync(dir, {force: true, recursive: true})
    })
  })

  describe('getUserGlobalStylesId', () => {
    it('extracts the numeric id from the wp:user-global-styles link, on the "pretty" permalink shape', () => {
      expect(getUserGlobalStylesId({_links: userGlobalStylesLink(123)})).toBe(123)
    })

    it('extracts the numeric id from the plain-permalink ?rest_route= shape too', () => {
      const item = {_links: {'wp:user-global-styles': [{href: 'https://example.com/?rest_route=/wp/v2/global-styles/456'}]}}

      expect(getUserGlobalStylesId(item)).toBe(456)
    })

    it('returns null when the link is absent', () => {
      expect(getUserGlobalStylesId({})).toBeNull()
    })
  })

  describe('getActiveThemeGlobalStyles', () => {
    it('returns the active block theme stylesheet and its editable global styles post id', async () => {
      const wp = fakeWp([
        {_links: userGlobalStylesLink(1), status: 'inactive', stylesheet: 'astra', theme_supports: {'block-templates': false}},
        {
          _links: userGlobalStylesLink(123),
          status: 'active',
          stylesheet: 'twentytwentyfour',
          theme_supports: {'block-templates': true},
        },
      ])

      await expect(getActiveThemeGlobalStyles(wp)).resolves.toEqual({id: 123, stylesheet: 'twentytwentyfour'})
    })

    it('names the active Loopress child after its parent, so the tracked file stays the same', async () => {
      const wp = fakeWp([
        {
          _links: userGlobalStylesLink(7),
          status: 'active',
          stylesheet: 'twentytwentyfive-loopress',
          template: 'twentytwentyfive',
          theme_supports: {'block-templates': true},
        },
      ])

      await expect(getActiveThemeGlobalStyles(wp)).resolves.toEqual({id: 7, stylesheet: 'twentytwentyfive'})
    })

    it('throws a clear error when the active theme is a classic theme', async () => {
      const wp = fakeWp([{status: 'active', stylesheet: 'astra', theme_supports: {'block-templates': false}}])

      await expect(getActiveThemeGlobalStyles(wp)).rejects.toThrow(/classic theme/u)
    })

    it('throws when no theme is reported active', async () => {
      const wp = fakeWp([{status: 'inactive', stylesheet: 'astra'}])

      await expect(getActiveThemeGlobalStyles(wp)).rejects.toThrow(/Could not determine the active theme/u)
    })

    it('throws a clear error when the active block theme has no resolvable global styles link', async () => {
      const wp = fakeWp([{status: 'active', stylesheet: 'twentytwentyfour', theme_supports: {'block-templates': true}}])

      await expect(getActiveThemeGlobalStyles(wp)).rejects.toThrow(/Could not resolve the editable Global Styles post/u)
    })
  })

  describe('canonicalGlobalStyles', () => {
    it('keeps only settings and styles', () => {
      expect(canonicalGlobalStyles({id: 1, settings: {color: {}}, styles: {typography: {}}} as never)).toEqual({
        settings: {color: {}},
        styles: {typography: {}},
      })
    })

    it('defaults missing settings/styles to empty objects', () => {
      expect(canonicalGlobalStyles({})).toEqual({settings: {}, styles: {}})
    })

    // What WordPress stores for a file pushed as written must compare equal to that file.
    it('reads a file and the form WordPress stores it in as the same', () => {
      const palette = [{color: '#FBF6EE', name: 'Cream', slug: 'base'}]
      const file = {
        settings: {blocks: {'core/button': {color: {palette}}}, border: {radiusSizes: [{name: 'S', size: '2px', slug: 's'}]}, color: {palette}, custom: {accent: 'var:preset|color|base'}},
        styles: {color: {background: 'var:preset|color|base'}, elements: {link: {color: {text: 'var:preset|color|accent-1'}}}},
      }
      const stored = {
        settings: {
          blocks: {'core/button': {color: {palette: {custom: palette}}}},
          border: {radiusSizes: {custom: [{name: 'S', size: '2px', slug: 's'}]}},
          color: {palette: {custom: palette}},
          custom: {accent: 'var(--wp--preset--color--base)'},
        },
        styles: {color: {background: 'var(--wp--preset--color--base)'}, elements: {link: {color: {text: 'var(--wp--preset--color--accent-1)'}}}},
      }

      expect(canonicalGlobalStyles(file)).toEqual(canonicalGlobalStyles(stored))
    })

    it('converts presets and references inside arrays, keeping scalars as they are', () => {
      expect(
        canonicalGlobalStyles({
          settings: {list: [{palette: {custom: [{color: 'var:preset|color|base'}]}}, 3, null, true]},
          styles: {blocks: [{color: 'var:preset|color|base'}, 'plain', 0, null, false]},
        }),
      ).toEqual({
        settings: {list: [{palette: [{color: 'var(--wp--preset--color--base)'}]}, 3, null, true]},
        styles: {blocks: [{color: 'var(--wp--preset--color--base)'}, 'plain', 0, null, false]},
      })
    })

    it('unwraps only a preset key whose custom origin is a list', () => {
      expect(
        canonicalGlobalStyles({settings: {color: {gradients: {custom: 'x'}, palette: null, text: {custom: []}}, fontSizes: ['a']}}).settings,
      ).toEqual({color: {gradients: {custom: 'x'}, palette: null, text: {custom: []}}, fontSizes: ['a']})
    })

    it('keeps a preset object that holds more than the custom origin', () => {
      const palette = {custom: [], theme: []}
      expect(canonicalGlobalStyles({settings: {color: {palette}}}).settings).toEqual({color: {palette}})
    })
  })

  describe('exact values and edge cases', () => {
    // Kadence, Hello Elementor, any classic theme with a theme.json: WordPress adds the support.
    it('refuses a theme that supports block templates but is not a block theme', async () => {
      const get = async (path: string) =>
        path === 'wp/v2/themes'
          ? [{status: 'active', stylesheet: 'kadence', theme_supports: {'block-templates': true}}]
          : makeCapabilities({theme: {active: 'kadence', isBlock: false}})
      const wp = {get} as unknown as WpClient

      await expect(getActiveThemeGlobalStyles(wp)).rejects.toThrow('The active theme "kadence" is a classic theme.')
      await expect(activeThemeStylesNote(wp, [], 'pull')).resolves.toBe('the active theme "kadence" is a classic theme, skipped')
    })

    it.each([
      ['an empty link list', {'wp:user-global-styles': []}],
      ['a link with an empty href', {'wp:user-global-styles': [{href: ''}]}],
      ['a link to another route', {'wp:user-global-styles': [{href: 'https://example.com/wp-json/wp/v2/themes/7'}]}],
      ['a link with a non-numeric id', {'wp:user-global-styles': [{href: 'https://example.com/wp-json/wp/v2/global-styles/abc'}]}],
      ['another relation only', {self: [{href: 'https://example.com/wp-json/wp/v2/global-styles/9'}]}],
    ])('returns null for %s', (_label, links) => {
      expect(getUserGlobalStylesId({_links: links})).toBeNull()
    })

    it('reads a multi-digit id completely', () => {
      expect(getUserGlobalStylesId({_links: userGlobalStylesLink(98_765)})).toBe(98_765)
    })

    it('reads the themes collection and uses the exact error messages', async () => {
      const get = async (path: string) => answerThemes(path, [{status: 'active', stylesheet: 'astra'}])

      await expect(getActiveThemeGlobalStyles({get} as unknown as WpClient)).rejects.toThrow(
        'Global Styles sync only supports block themes (Full Site Editing). The active theme "astra" is a classic theme.',
      )
      await expect(getActiveThemeGlobalStyles(fakeWp([]))).rejects.toThrow(/^Could not determine the active theme on WordPress\.$/u)
      await expect(
        getActiveThemeGlobalStyles(fakeWp([{status: 'active', stylesheet: 'tt4', theme_supports: {'block-templates': true}}])),
      ).rejects.toThrow(
        'Could not resolve the editable Global Styles post for "tt4". Requires an admin-capable account (edit_theme_options) on WordPress 5.9+.',
      )
    })

    it('defaults only a null or missing value, keeping any other falsy one', () => {
      expect(canonicalGlobalStyles({settings: null, styles: 0})).toEqual({settings: {}, styles: 0})
    })
  })

  describe('globalStylesFiles', () => {
    it('lists only the Global Styles files of a folder, none when it is missing', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lps-global-styles-'))
      try {
        writeFileSync(join(dir, 'tt4-global-styles.json'), '{}')
        writeFileSync(join(dir, 'notes.json'), '{}')

        expect(await globalStylesFiles(dir)).toEqual(['tt4-global-styles.json'])
        expect(await globalStylesFiles(join(dir, 'missing'))).toEqual([])
      } finally {
        rmSync(dir, {force: true, recursive: true})
      }
    })
  })

  describe('keepFileForm', () => {
    const reference = 'var:preset|color|cream'
    const expanded = 'var(--wp--preset--color--cream)'
    const cream = {color: '#FBF6EE', slug: 'cream'}
    const ink = {color: '#111111', slug: 'ink'}

    it('keeps an unchanged reference next to a changed value', () => {
      const file = {styles: {color: {background: reference, text: '#000000'}}}
      const site = {styles: {color: {background: expanded, text: '#222222'}}}

      expect(keepFileForm(file, site)).toEqual({styles: {color: {background: reference, text: '#222222'}}})
    })

    it('drops a key removed on the site and adds a new one', () => {
      const file = {styles: {color: {background: reference, text: '#000000'}}}
      const site = {styles: {color: {background: expanded, link: '#333333'}}}

      expect(keepFileForm(file, site)).toEqual({styles: {color: {background: reference, link: '#333333'}}})
    })

    it('keeps a palette keyed by "custom" in the file when it did not change', () => {
      const palette = {custom: [cream]}
      const file = {settings: {color: {palette}}, styles: {}}
      const site = {settings: {color: {palette: [cream]}}, styles: {spacing: {blockGap: '1rem'}}}

      expect(keepFileForm(file, site)).toEqual({settings: {color: {palette}}, styles: {spacing: {blockGap: '1rem'}}})
    })

    it('writes an array when a palette keyed by "custom" changed, keeping its unchanged references', () => {
      const file = {settings: {color: {palette: {custom: [{color: reference, slug: 'cream'}, ink]}}}}
      const site = {settings: {color: {palette: [{color: expanded, slug: 'cream'}, {...ink, color: '#222222'}]}}}

      expect(keepFileForm(file, site)).toEqual({
        settings: {color: {palette: [{color: reference, slug: 'cream'}, {...ink, color: '#222222'}]}},
      })
    })

    it('writes an empty array when a palette keyed by "custom" was emptied', () => {
      const file = {settings: {color: {palette: {custom: [cream]}}}}

      expect(keepFileForm(file, {settings: {color: {palette: []}}})).toEqual({settings: {color: {palette: []}}})
    })

    it('drops a palette entry removed on the site', () => {
      const file = {settings: {color: {palette: [cream, ink]}}}

      expect(keepFileForm(file, {settings: {color: {palette: [ink]}}})).toEqual({settings: {color: {palette: [ink]}}})
    })
  })
})
