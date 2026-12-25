import {expect, it} from 'vitest'

import {withHiddenAliases} from '../../src/core/hidden-aliases.js'

it('declares the old names on the command as an ordinary static, which the oclif manifest copies', () => {
  class Push {
    id = 'push'
  }

  expect(withHiddenAliases(Push, ['api:push'])).toBe(Push)
  expect(Object.entries(Push)).toEqual([['hiddenAliases', ['api:push']]])
  // Declared again, the last list wins instead of throwing.
  expect(Object.entries(withHiddenAliases(Push, ['old:push']))).toEqual([['hiddenAliases', ['old:push']]])
})
