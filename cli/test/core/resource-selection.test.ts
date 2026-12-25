import {describe, expect, it, vi} from 'vitest'

import {parseSelectionFlag, selectResources} from '../../src/core/resource-selection.js'

const fail = (message: string): never => {
  throw new Error(message)
}

describe('parseSelectionFlag, the api to route rename', () => {
  it('still accepts "api" as "route", with a warning', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      expect(parseSelectionFlag(['api,acf'], 'only', ['acf', 'route'], fail)).toEqual(['route', 'acf'])
      expect(write).toHaveBeenCalledWith(expect.stringContaining('`--only api` is now `--only route`'))
    } finally {
      write.mockRestore()
    }
  })

  it('rejects "api" when the command has no route resource', () => {
    expect(() => parseSelectionFlag(['api'], 'only', ['acf'], fail)).toThrow(/Unknown resource "api"/u)
  })
})

describe('parseSelectionFlag', () => {
  it('accepts comma-separated and repeated values', () => {
    expect(parseSelectionFlag(['acf,page', ' menu '], 'only', ['acf', 'page', 'menu'], fail)).toEqual(['acf', 'page', 'menu'])
  })

  it('selects nothing without the flag', () => {
    expect(parseSelectionFlag(undefined, 'only', ['acf'], fail)).toEqual([])
  })

  it('rejects an unknown id', () => {
    expect(() => parseSelectionFlag(['nope'], 'skip', ['acf'], fail)).toThrow('Unknown resource "nope" in --skip')
  })
})

describe('selectResources', () => {
  const all = ['a', 'b', 'c'] as const

  it('keeps everything without a flag', () => {
    expect(selectResources(all)).toEqual(['a', 'b', 'c'])
  })

  it('keeps the order of the full list, not of --only', () => {
    expect(selectResources(all, ['c', 'a'])).toEqual(['a', 'c'])
  })

  it('applies --skip after --only', () => {
    expect(selectResources(all, ['a', 'b'], ['b'])).toEqual(['a'])
  })
})
