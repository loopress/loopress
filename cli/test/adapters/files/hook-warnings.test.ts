import {describe, expect, it} from 'vitest'

import {securityHookWarnings} from '../../../src/adapters/files/hook-warnings.js'

describe('securityHookWarnings', () => {
  it('warns on a Filter inside a grouped declaration', () => {
    const code = "<?php\n#[Action('init'), Filter('user_has_cap')]\npublic function caps($c) {}\n"
    expect(securityHookWarnings('caps', code)).toHaveLength(1)
  })

  it('keeps a real throw warning-free and ignores a commented one', () => {
    expect(securityHookWarnings('a', "#[Filter('user_has_cap', onError: 'throw')]\nfunction a() {}")).toEqual([])
    expect(securityHookWarnings('a', "#[Filter('user_has_cap', /* onError: 'throw' */)]\nfunction a() {}")).toHaveLength(1)
  })
})
