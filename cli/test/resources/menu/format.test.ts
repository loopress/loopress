import {describe, expect, it} from 'vitest'

import {getMenuSlug, menuEndpoint, menuFileProblem} from '../../../src/resources/menu/format.js'

describe('menu-format', () => {
  it('builds the per-menu endpoint with the slug URL-encoded', () => {
    expect(menuEndpoint('main')).toBe('loopress/v1/menus/main')
    expect(menuEndpoint('a b/c')).toBe('loopress/v1/menus/a%20b%2Fc')
  })

  it.each([
    [{slug: 'main'}, 'main'],
    [{slug: ' main '}, ' main '],
    [{slug: ' '.repeat(3)}, null],
    [{slug: ''}, null],
    [{slug: 3}, null],
    [{}, null],
  ])('getMenuSlug(%j) is %j', (data, expected) => {
    expect(getMenuSlug(data)).toBe(expected)
  })

  // What sanitize_title() of WordPress 7.2 answered for each, read on a real site.
  it.each([
    ['Up-Case', 'up-case'],
    ['été chic', 'ete-chic'],
    ['a--b', 'a-b'],
    ['-a-', 'a'],
    [' main ', 'main'],
    ['日本', '%e6%97%a5%e6%9c%ac'],
    ['%E6%97%A5', '%e6%97%a5'],
    ['Привет', '%d0%bf%d1%80%d0%b8%d0%b2%d0%b5%d1%82'],
    ['a.b', 'a-b'],
    ['a/b', 'a-b'],
    ['100% off', '100-off'],
    ['a&b', 'ab'],
    ['x’y', 'xy'],
    ['Œuvre', 'oeuvre'],
    ['æ ø å ł đ', 'ae-o-a-l-d'],
    ['a–b', 'a-b'],
    ['<b>x</b>y', 'xy'],
    ['<<a>script>x', 'x'],
    ['ab'.repeat(120), 'ab'.repeat(100)],
    ['a%e2%80%93b', 'a-b'],
    ['a%c2%a0b', 'a-b'],
    ['x%e2%80%99y', 'xy'],
    [`${'a'.repeat(199)}%e6`, 'a'.repeat(199)],
  ])('refuses the slug %j, which WordPress stores as %j', (slug, stored) => {
    expect(menuFileProblem({items: [], slug})).toContain(`write "slug": "${stored}"`)
    expect(menuFileProblem({items: [], slug: stored})).toBeNull()
  })

  it.each(['main', 'a_b', '_a_', 'footer-2', '%e6%97%a5'])('accepts the slug %j, which WordPress keeps', (slug) => {
    expect(menuFileProblem({items: [], slug})).toBeNull()
  })

  it('refuses a slug WordPress would empty', () => {
    expect(menuFileProblem({items: [], slug: '+'})).toBe('"slug": "+" holds no letter or digit WordPress keeps in a slug')
  })
})
