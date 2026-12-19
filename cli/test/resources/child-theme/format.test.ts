import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {parsePartFile, parseTemplateFile, readLocalTemplates} from '../../../src/resources/child-theme/format.js'

describe('parseTemplateFile', () => {
  it('reads title and postTypes from the header and strips it', () => {
    expect(parseTemplateFile('landing', '<!--\ntitle: Landing\npostTypes: page, post\n-->\n<!-- wp:post-content /-->')).toEqual({
      html: '<!-- wp:post-content /-->',
      postTypes: ['page', 'post'],
      slug: 'landing',
      title: 'Landing',
    })
  })

  it('keeps a leading block delimiter as markup and declares nothing', () => {
    const raw = '<!-- wp:template-part {"slug":"header"} /-->\n<!-- wp:post-content /-->'

    expect(parseTemplateFile('single', raw)).toEqual({html: raw, slug: 'single'})
  })

  it('refuses a template-part block pinned to a theme, and an unknown header key', () => {
    expect(() => parseTemplateFile('single', '<!-- wp:template-part {"slug":"header","theme":"twentytwentyfive"} /-->')).toThrow(
      'a template-part block has a "theme" attribute',
    )
    expect(() => parseTemplateFile('single', '<!-- description: x -->\n<p/>')).toThrow('unknown header key "description" (allowed: title, postTypes)')
  })
})

describe('parsePartFile', () => {
  it('derives area from the name and title from the slug', () => {
    expect(parsePartFile('header-large-title', '<p/>')).toEqual({area: 'header', html: '<p/>', slug: 'header-large-title', title: 'Header large title'})
    expect(parsePartFile('footer', '<p/>').area).toBe('footer')
    expect(parsePartFile('sidebar', '<p/>').area).toBe('uncategorized')
    expect(parsePartFile('headers', '<p/>').area).toBe('uncategorized')
  })

  it('lets the header override area and title', () => {
    expect(parsePartFile('promo', '<!--\ntitle: Promo bar\narea: header\n-->\n<p/>')).toEqual({area: 'header', html: '<p/>', slug: 'promo', title: 'Promo bar'})
  })
})

describe('readLocalTemplates', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-templates-'))
    mkdirSync(join(dir, 'templates'))
    mkdirSync(join(dir, 'parts'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('reads both directories and reports every problem at once', async () => {
    writeFileSync(join(dir, 'templates', 'single.html'), '<p/>')
    writeFileSync(join(dir, 'templates', 'bad.php'), '<?php')
    writeFileSync(join(dir, 'parts', 'header.html'), '<p/>')
    writeFileSync(join(dir, 'parts', 'Bad.html'), '<p/>')

    const result = await readLocalTemplates(join(dir, 'templates'), join(dir, 'parts'))

    expect(result.templates.map((template) => template.slug)).toEqual(['single'])
    expect(result.parts.map((part) => part.slug)).toEqual(['header'])
    expect(result.problems).toHaveLength(2)
  })

  it('accepts the "_" of post type and taxonomy slugs, still refuses uppercase and spaces', async () => {
    writeFileSync(join(dir, 'templates', 'taxonomy-download_tag.html'), '<p/>')
    writeFileSync(join(dir, 'parts', 'my_header.html'), '<p/>')
    writeFileSync(join(dir, 'templates', 'Single.html'), '<p/>')
    writeFileSync(join(dir, 'templates', 'my page.html'), '<p/>')

    const result = await readLocalTemplates(join(dir, 'templates'), join(dir, 'parts'))

    expect(result.templates.map((template) => template.slug)).toEqual(['taxonomy-download_tag'])
    expect(result.parts.map((part) => part.slug)).toEqual(['my_header'])
    expect(result.problems.map((problem) => problem.message)).toEqual([
      'the file name must be lowercase letters, digits, "_" and "-" (e.g. "taxonomy-download_tag.html")',
      'the file name must be lowercase letters, digits, "_" and "-" (e.g. "taxonomy-download_tag.html")',
    ])
  })

  it('treats missing directories as empty', async () => {
    expect(await readLocalTemplates(join(dir, 'nope'), join(dir, 'nope2'))).toEqual({parts: [], problems: [], templates: []})
  })

  it('drops empty post types and only reads a header or footer area from the slug start', () => {
    expect(parseTemplateFile('single', '<!--\npostTypes: post, ,page,\n-->\n<p/>').postTypes).toEqual(['post', 'page'])
    expect(parsePartFile('site-header', '<p/>').area).toBe('uncategorized')
    expect(parsePartFile('footer', '<p/>').area).toBe('footer')
  })
})
