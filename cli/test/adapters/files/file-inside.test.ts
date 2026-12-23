import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {fileInside} from '../../../src/adapters/files/file-tree.js'

describe('fileInside', () => {
  it.each(['group_a.json', 'invoice/[id].php', '..hidden.json', 'a/../b.json'])('accepts %s', (name) => {
    expect(fileInside('acf', name)).toBe(join('acf', name))
  })

  it.each(['../x.json', '../../x.json', 'a/../../x.json', '..', '.', ''])('refuses "%s"', (name) => {
    expect(() => fileInside('acf', name)).toThrow('Refusing the file name')
  })
})
