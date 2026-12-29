import {Buffer} from 'node:buffer'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {activateExclusions} from '../../../src/adapters/files/exclude.js'
import {buildMetaFile} from '../../../src/resources/snippet/format.js'
import {loadSnippets} from '../../../src/resources/snippet/load.js'

describe('loadSnippets', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-load-snippets-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const sorted = <T extends {path: string}>(snippets: T[]): T[] => snippets.toSorted((a, b) => a.path.localeCompare(b.path))

  it('defaults every field from the file alone, by extension', async () => {
    for (const file of ['a.css', 'b.html', 'c.js', 'd.php', 'e.txt']) writeFileSync(join(dir, file), `code of ${file}`)

    const snippets = sorted(await loadSnippets(dir))

    expect(snippets.map((snippet) => [snippet.type, snippet.location])).toEqual([
      ['css', 'header'],
      ['html', 'footer'],
      ['js', 'footer'],
      ['php', 'everywhere'],
      ['text', 'footer'],
    ])
    expect(snippets[3]).toEqual({
      active: false,
      code: 'code of d.php',
      description: undefined,
      id: undefined,
      insertMethod: 'auto',
      location: 'everywhere',
      name: 'd',
      path: join(dir, 'd.php'),
      priority: 10,
      shortcodeAttributes: [],
      tags: [],
      type: 'php',
    })
  })

  it('reads the sidecar JSON over the defaults', async () => {
    writeFileSync(join(dir, 'banner.php'), '<?php echo 1;')
    writeFileSync(
      join(dir, 'banner.json'),
      JSON.stringify({
        active: true,
        description: '',
        id: 7,
        insertMethod: 'shortcode',
        location: 'FRONTEND',
        name: 'Banner',
        priority: 20,
        shortcodeAttributes: ['size', '3'],
        tags: ['promo', '2'],
        type: 'HTML',
      }),
    )

    expect(await loadSnippets(dir)).toEqual([
      {
        active: true,
        code: '<?php echo 1;',
        description: '',
        id: 7,
        insertMethod: 'shortcode',
        location: 'frontend',
        name: 'Banner',
        path: join(dir, 'banner.php'),
        priority: 20,
        shortcodeAttributes: ['size', '3'],
        tags: ['promo', '2'],
        type: 'html',
      },
    ])
  })

  it('falls back to the file name for an empty name', async () => {
    writeFileSync(join(dir, 'style.css'), 'a{}')
    writeFileSync(join(dir, 'style.json'), JSON.stringify({name: ''}))

    const [snippet] = await loadSnippets(dir)

    expect(snippet).toMatchObject({active: false, location: 'header', name: 'style', priority: 10, type: 'css'})
  })

  it('loads the sidecar a pull writes, every key set', async () => {
    const pulled = buildMetaFile({
      active: true,
      code: 'echo 1;',
      description: 'A <b>banner</b>',
      id: 7,
      insertMethod: 'shortcode',
      location: 'frontend',
      name: 'Banner',
      priority: 5,
      shortcodeAttributes: ['size'],
      tags: ['promo'],
      type: 'php',
    })
    const meta: unknown = JSON.parse(pulled)
    writeFileSync(join(dir, '7-banner.php'), '<?php echo 1;')
    writeFileSync(join(dir, '7-banner.json'), JSON.stringify({$schema: 'https://example.com/snippet.schema.json', ...(meta as Record<string, unknown>)}))
    const skipped: string[] = []

    const [snippet] = await loadSnippets(dir, (message) => {
      skipped.push(message)
    })

    expect(skipped).toEqual([])
    expect(snippet).toMatchObject({active: true, description: 'A <b>banner</b>', id: 7, priority: 5, shortcodeAttributes: ['size'], tags: ['promo']})
  })

  it.each([
    [{active: '0'}, '"active": "0" must be true or false'],
    [{active: 1}, '"active": 1 must be true or false'],
    [{priority: '5'}, '"priority": "5" must be a number'],
    [{id: '7'}, '"id": "7" must be an integer'],
    [{name: 3}, '"name": 3 must be a string'],
    [{description: null}, '"description": null must be a string'],
    [{tags: 'promo'}, '"tags": "promo" must be an array of strings'],
    [{shortcodeAttributes: ['size', 3]}, '"shortcodeAttributes": ["size",3] must be an array of strings'],
    [{insertMethod: 'inline'}, '"insertMethod": "inline" must be one of auto, shortcode'],
    [{location: 'sidebar'}, '"location": "sidebar" must be one of'],
    [{type: 'sass'}, '"type": "sass" must be one of css, html, js, php, text'],
    [{actve: true, nmae: 'x'}, 'unknown keys: "actve", "nmae" (known: active, description, id, insertMethod, location, name, priority, shortcodeAttributes, tags, type)'],
    [{Location: 'header'}, 'unknown key: "Location"'],
  ])('refuses the snippet of a sidecar with %j, naming the file', async (meta, problem) => {
    writeFileSync(join(dir, 'c.css'), 'body{}')
    writeFileSync(join(dir, 'c.json'), JSON.stringify(meta))
    const skipped: string[] = []

    const snippets = await loadSnippets(dir, (message) => {
      skipped.push(message)
    })

    expect(snippets).toEqual([])
    expect(skipped).toHaveLength(1)
    expect(skipped[0]).toContain(`Skipping "${join(dir, 'c.json')}": ${problem}`)
  })

  it('skips only the snippet with a broken sidecar or an unreadable file, and ignores other files', async () => {
    writeFileSync(join(dir, 'good.php'), '<?php')
    writeFileSync(join(dir, 'broken.php'), '<?php')
    writeFileSync(join(dir, 'broken.json'), '{nope')
    mkdirSync(join(dir, 'folder.js'))
    writeFileSync(join(dir, 'notes.md'), '# notes')
    const skipped: string[] = []

    const snippets = await loadSnippets(dir, (message) => {
      skipped.push(message)
    })

    expect(snippets.map((snippet) => snippet.name)).toEqual(['good'])
    const sortedSkips = skipped.toSorted((a, b) => a.localeCompare(b))
    expect(sortedSkips).toHaveLength(2)
    expect(sortedSkips[0]).toMatch(/JSON/u)
    expect(sortedSkips[0]?.startsWith(`Skipping "${join(dir, 'broken.json')}": `)).toBe(true)
    expect(sortedSkips[1]).toMatch(/EISDIR/u)
    expect(sortedSkips[1]?.startsWith(`Skipping "${join(dir, 'folder.js')}": `)).toBe(true)
  })

  it('skips silently without a callback', async () => {
    writeFileSync(join(dir, 'broken.php'), '<?php')
    writeFileSync(join(dir, 'broken.json'), '{nope')

    expect(await loadSnippets(dir)).toEqual([])
  })

  it('explains a missing directory', async () => {
    await expect(loadSnippets(join(dir, 'missing'))).rejects.toThrow(/^Error loading snippets: ENOENT/u)
  })

  it('ignores a description that is not a string and an id that is not a number', async () => {
    writeFileSync(join(dir, 'a.php'), '<?php')
    writeFileSync(join(dir, 'a.json'), JSON.stringify({description: 5, id: '3'}))

    const [snippet] = await loadSnippets(dir)

    expect(snippet?.description).toBeUndefined()
    expect(snippet?.id).toBeUndefined()
  })

  it('skips a code file or a sidecar that is not UTF-8, naming it', async () => {
    writeFileSync(join(dir, 'code.php'), Buffer.from('<?php // caf\u{E9}', 'latin1'))
    writeFileSync(join(dir, 'meta.php'), '<?php')
    writeFileSync(join(dir, 'meta.json'), Buffer.from('{"name": "caf\u{E9}"}', 'latin1'))
    const skipped: string[] = []

    expect(
      await loadSnippets(dir, (message) => {
        skipped.push(message)
      }),
    ).toEqual([])
    expect(skipped).toEqual(['code.php', 'meta.json'].map((file) => `Skipping "${join(dir, file)}": not valid UTF-8, save it as UTF-8 and push again`))
  })

  it('skips a snippet whose sidecar is not a JSON object, or cannot be read', async () => {
    writeFileSync(join(dir, 'list.php'), '<?php')
    writeFileSync(join(dir, 'list.json'), '"text"')
    writeFileSync(join(dir, 'dir.php'), '<?php')
    mkdirSync(join(dir, 'dir.json'))
    const skipped: string[] = []

    expect(
      await loadSnippets(dir, (message) => {
        skipped.push(message)
      }),
    ).toEqual([])
    expect(skipped.toSorted((a, b) => a.localeCompare(b))).toEqual([
      // Newer Node versions append the path to the EISDIR message.
      expect.stringMatching(/^Skipping ".*dir\.json": EISDIR: illegal operation on a directory, read/u),
      `Skipping "${join(dir, 'list.json')}": not a JSON object`,
    ])
  })

  it('leaves out the files the environment excludes', async () => {
    writeFileSync(join(dir, 'kept.php'), '<?php')
    writeFileSync(join(dir, 'held.php'), '<?php')
    activateExclusions({config: {environments: {production: {exclude: ['held.php']}}}, cwd: dir, envName: 'production', honors: true})
    try {
      expect((await loadSnippets(dir)).map((snippet) => snippet.name)).toEqual(['kept'])
    } finally {
      activateExclusions({config: {}, cwd: dir, envName: 'production', honors: false})
    }
  })

  it('keeps the listing error as the cause', async () => {
    const error = await loadSnippets(join(dir, 'missing')).catch((error_: unknown) => error_)
    expect((error as Error).cause).toMatchObject({code: 'ENOENT'})
  })
})

