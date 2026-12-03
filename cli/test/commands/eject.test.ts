import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import Eject from '../../src/commands/eject.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'

let dir: string
const write = (path: string, content: string): void => {
  mkdirSync(dirname(join(dir, path)), {recursive: true})
  writeFileSync(join(dir, path), content)
}

function run(argv: string[]) {
  const cmd = new Eject(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  return {logs, run: async () => cmd.run()}
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lps-eject-cmd-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  write('loopress.json', '{}')
})

afterEach(() => {
  rmSync(dir, {force: true, recursive: true})
})

describe('lps eject', () => {
  it('refuses with every unsupported resource and writes nothing', async () => {
    write('cpt/bad.json', '[1]')
    const {run: go} = run([])
    await expect(go()).rejects.toThrow(
      'Nothing was written: lps eject cannot turn these into plain WordPress code yet.\n  cpt/bad.json: not a JSON object of arguments\nSee https://docs.loopress.dev/cli/eject/ for what is supported.',
    )
    expect(existsSync(join(dir, 'eject'))).toBe(false)
  })

  it('lists what it would write on a dry run', async () => {
    write('cpt/book.json', '{"public":true}')
    const {logs, run: go} = run(['--dry-run'])
    await go()
    const slug = basename(dir).toLowerCase().replaceAll(/[^a-z0-9]+/gu, '-') ?? ''
    const lines = logs.log.mock.calls.map(([line]) => String(line))
    expect(lines[0]).toBe(`Plugin "${slug}" in ${join(dir, 'eject', slug)}`)
    expect(lines.slice(1)).toEqual([
      '  1 post type: register_post_type()',
      `  + ${slug}.php`,
      '  + bootstrap.php',
      'Dry run, nothing written.',
    ])
    expect(existsSync(join(dir, 'eject'))).toBe(false)
  })

  it('writes the plugin to --out and prints the switch steps', async () => {
    write('cpt/book.json', '{"public":true}')
    write('apps/shop/index.html', '')
    const out = join(dir, 'plugin-out')
    const {logs, run: go} = run(['--out', out])
    await go()
    expect(readFileSync(join(out, 'bootstrap.php'), 'utf8')).toContain("register_post_type('book'")
    const lines = logs.log.mock.calls.map(([line]) => String(line))
    expect(lines[1]).toBe('  1 post type: register_post_type()')
    expect(lines[2]).toMatch(/^2 file\(s\) written\. Nothing changed on any site\.$/u)
    expect(lines[3]).toBe('To switch:')
    expect(lines[4]).toMatch(/^ {2}0\. apps\/ is not ejected/u)
    const slug = lines[0]?.match(/^Plugin "(.+)" in /u)?.[1] ?? ''
    expect(lines.slice(5)).toEqual([
      `  1. Install ${slug}/ on the site and activate it (it stays idle while Loopress is active).`,
      '  2. Deactivate Loopress, then check the site.',
      '  3. Uninstall Loopress (it deletes wp-content/loopress/, which nothing uses anymore).',
    ])
  })

  it('says when nothing runs through Loopress', async () => {
    const {logs, run: go} = run(['--out', join(dir, 'o')])
    await go()
    expect(logs.log).toHaveBeenCalledWith('  nothing runs through Loopress at runtime: the plugin is empty')
  })

  it('does not replace an existing folder without --force, and replaces it with it', async () => {
    const out = join(dir, 'o')
    write('o/old.txt', 'old')
    await expect(run(['--out', out]).run()).rejects.toThrow(`${out} already exists. Pass --force to replace it.`)
    expect(existsSync(join(out, 'old.txt'))).toBe(true)
    await run(['--out', out, '--force']).run()
    expect(existsSync(join(out, 'old.txt'))).toBe(false)
    expect(existsSync(join(out, 'bootstrap.php'))).toBe(true)
  })
})
