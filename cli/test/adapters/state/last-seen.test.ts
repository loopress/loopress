import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {readLastSeen, writeLastSeen} from '../../../src/adapters/state/last-seen.js'
import {findOrphanedFiles, findUnpushedFiles, numericPrefixKey} from '../../../src/core/find-orphaned-files.js'
import {readJson} from '../../helpers/read-json.js'

describe('last seen', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-last-seen-test-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('reads undefined when nothing was recorded or the file is corrupted', async () => {
    await expect(readLastSeen(dir, 'snippet', 'staging')).resolves.toBeUndefined()

    mkdirSync(join(dir, '.loopress', 'last-seen', 'snippet'), {recursive: true})
    writeFileSync(join(dir, '.loopress', 'last-seen', 'snippet', 'staging.json'), '{nope')
    await expect(readLastSeen(dir, 'snippet', 'staging')).resolves.toBeUndefined()
  })

  it('round-trips keys and state per environment, replacing the keys of the previous pull', async () => {
    await writeLastSeen(dir, 'acf', 'staging', {keys: ['group/group_a'], state: new Map([['group/group_a', {title: 'A'}]])})
    await writeLastSeen(dir, 'acf', 'staging', {keys: ['group/group_b']})

    const seen = await readLastSeen(dir, 'acf', 'staging')
    expect([...(seen?.keys ?? [])]).toEqual(['group/group_b'])
    expect(seen?.state?.get('group/group_a')).toEqual({title: 'A'})
    await expect(readLastSeen(dir, 'acf', 'production')).resolves.toBeUndefined()
  })

  it('replaces only its scope, keeping the keys and state of the other types', async () => {
    await writeLastSeen(dir, 'acf', 'staging', {keys: ['group/a', 'post_type/p'], state: new Map([['group/a', 1], ['post_type/p', 2]])})
    await writeLastSeen(dir, 'acf', 'staging', {keys: ['group/b'], scope: 'group/', state: new Map([['group/b', 3]])})

    const seen = await readLastSeen(dir, 'acf', 'staging')
    expect([...(seen?.keys ?? [])]).toEqual(['group/b', 'post_type/p'])
    expect([...(seen?.state ?? [])]).toEqual([['group/b', 3], ['post_type/p', 2]])
  })

  it('keeps environments whose names sanitize alike in separate records', async () => {
    await writeLastSeen(dir, 'snippet', 'staging.eu', {keys: ['1']})
    await expect(readLastSeen(dir, 'snippet', 'staging-eu')).resolves.toBeUndefined()
    await expect(readLastSeen(dir, 'snippet', 'staging.eu')).resolves.toBeDefined()
  })

  it('writes one sorted JSON file per resource and environment, with a self-ignoring .loopress', async () => {
    vi.useFakeTimers({now: new Date('2026-12-06T10:00:00.000Z'), toFake: ['Date']})
    try {
      await writeLastSeen(dir, 'theme/child', 'staging.eu', {keys: ['b', 'a'], state: new Map([['a', {title: 'A'}]])})
      await writeLastSeen(dir, 'theme/child', 'production', {keys: ['c']})
    } finally {
      vi.useRealTimers()
    }

    const hash = createHash('sha256').update('staging.eu').digest('hex').slice(0, 8)
    const resourceDir = join(dir, '.loopress', 'last-seen', 'theme-child')
    expect(readdirSync(resourceDir).toSorted((a, b) => a.localeCompare(b))).toEqual(['production.json', `staging-eu-${hash}.json`])
    expect(readFileSync(join(resourceDir, `staging-eu-${hash}.json`), 'utf8')).toBe(
      JSON.stringify({keys: ['a', 'b'], state: {a: {title: 'A'}}, updatedAt: '2026-12-06T10:00:00.000Z'}, null, 2) + '\n',
    )
    expect(readFileSync(join(resourceDir, 'production.json'), 'utf8')).toBe(
      JSON.stringify({keys: ['c'], updatedAt: '2026-12-06T10:00:00.000Z'}, null, 2) + '\n',
    )
    expect(readFileSync(join(dir, '.loopress', '.gitignore'), 'utf8')).toBe('# Written by the Loopress CLI: local rollback snapshots, never commit them.\n*\n')
  })

  it('keeps an existing .loopress/.gitignore as it is', async () => {
    mkdirSync(join(dir, '.loopress'))
    writeFileSync(join(dir, '.loopress', '.gitignore'), 'mine\n')

    await writeLastSeen(dir, 'snippet', 'staging', {keys: ['1']})

    expect(readFileSync(join(dir, '.loopress', '.gitignore'), 'utf8')).toBe('mine\n')
    expect(existsSync(join(dir, '.loopress', 'last-seen', 'snippet', 'staging.json'))).toBe(true)
  })

  it('reads back the keys, the state and the date it recorded', async () => {
    mkdirSync(join(dir, '.loopress', 'last-seen', 'snippet'), {recursive: true})
    writeFileSync(join(dir, '.loopress', 'last-seen', 'snippet', 'staging.json'), JSON.stringify({keys: ['1'], state: {1: 'x'}, updatedAt: 'then'}))

    const seen = await readLastSeen(dir, 'snippet', 'staging')
    expect(seen).toEqual({keys: new Set(['1']), state: new Map([['1', 'x']]), updatedAt: 'then'})
  })

  it('reads undefined for a record of the wrong shape, and throws on any other read error', async () => {
    mkdirSync(join(dir, '.loopress', 'last-seen', 'snippet', 'staging.json'), {recursive: true})
    await expect(readLastSeen(dir, 'snippet', 'staging')).rejects.toMatchObject({code: 'EISDIR'})

    writeFileSync(join(dir, '.loopress', 'last-seen', 'snippet', 'production.json'), JSON.stringify({keys: 'nope', updatedAt: 'then'}))
    await expect(readLastSeen(dir, 'snippet', 'production')).resolves.toBeUndefined()
  })

  it('records an empty state when a scoped write has none', async () => {
    await writeLastSeen(dir, 'acf', 'staging', {keys: ['group/a'], scope: 'group/'})

    const raw = readJson(dir, '.loopress', 'last-seen', 'acf', 'staging.json') as {state?: unknown}
    expect(raw.state).toEqual({})
    expect((await readLastSeen(dir, 'acf', 'staging'))?.state).toEqual(new Map())
  })

  it('keeps the previous state when an unscoped write has none', async () => {
    await writeLastSeen(dir, 'snippet', 'staging', {keys: ['1'], state: new Map([['1', 'x']])})
    await writeLastSeen(dir, 'snippet', 'staging', {keys: ['2']})

    const seen = await readLastSeen(dir, 'snippet', 'staging')
    expect([...(seen?.keys ?? [])]).toEqual(['2'])
    expect(seen?.state).toEqual(new Map([['1', 'x']]))
  })
})

describe('pull orphans with a last-seen set', () => {
  let dir: string
  const matcher = {extensions: ['.php'], key: numericPrefixKey}

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-last-seen-orphans-'))
    writeFileSync(join(dir, '3-gone.php'), '<?php')
    writeFileSync(join(dir, '9-never-pushed.php'), '<?php')
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  it('deletes only a file the site held before, and lists the others as not on the site yet', async () => {
    const seen = new Set(['3'])
    await expect(findOrphanedFiles(dir, new Set(), matcher, seen)).resolves.toEqual(['3-gone.php'])
    await expect(findUnpushedFiles(dir, new Set(), matcher, seen)).resolves.toEqual(['9-never-pushed.php'])
  })

  it('keeps every file with nothing recorded (a fresh clone)', async () => {
    await expect(findOrphanedFiles(dir, new Set(), matcher, new Set())).resolves.toEqual([])
    await expect(findUnpushedFiles(dir, new Set(), matcher, new Set())).resolves.toHaveLength(2)
  })
})
