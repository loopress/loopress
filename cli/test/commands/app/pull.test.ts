import {confirm} from '@inquirer/prompts'
import {Buffer} from 'node:buffer'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import {writeLastSeen} from '../../../src/adapters/state/last-seen.js'
import Pull from '../../../src/commands/app/pull.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'
import {sha256} from '../../helpers/sha256.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))

type PullInternals = {
  dryRun: boolean
  localApps(path: string): Promise<Map<string, string>>
  localConfig: LoopressLocalConfig
  overwrite: boolean
  siteConfig: EnvironmentConfig
  wpClient: {get: ReturnType<typeof vi.fn>}
  yes: boolean
}

// The project root, where the last-seen apps are recorded. Outside Git: --overwrite, the pull
// plan's protection is covered by test/core/pull-plan-family.test.ts.
let root: string

function b64(s: string): string {
  return Buffer.from(s).toString('base64')
}

// Routes the two GET shapes `pullApp` issues: the manifest, then one asset per file.
function remote(apps: Array<{committed: boolean; name: string}>, files: Record<string, Record<string, string>>) {
  return vi.fn(async (path: string) => {
    if (path === 'loopress/v1/apps') return apps
    const manifestMatch = /^loopress\/v1\/apps\/([^/]+)\/manifest$/u.exec(path)
    if (manifestMatch) {
      const [, name = ''] = manifestMatch
      return {
        buildId: 'abc123',
        entry: {scripts: ['assets/app.js'], styles: []},
        files: Object.keys(files[name] ?? {}).map((p) => ({path: p, sha256: 'x', size: 1})),
        mountSelector: `#loopress-app-${name}`,
        name,
        routing: 'hash',
      }
    }

    const assetMatch = /^loopress\/v1\/apps\/([^/]+)\/asset\?path=(.+)$/u.exec(path)
    if (assetMatch) {
      const [, name = '', encoded = ''] = assetMatch
      return {content: b64(files[name]?.[decodeURIComponent(encoded)] ?? '')}
    }

    throw new Error(`unexpected GET ${path}`)
  })
}

function makeCmd(argv: string[], dryRun = false) {
  const cmd = new Pull(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  const internals = cmd as unknown as PullInternals
  internals.dryRun = dryRun
  internals.overwrite = true
  internals.yes = false
  internals.localConfig = {rootDir: root}
  internals.siteConfig = makeEnv('staging', 'https://staging.acme.com')
  return {cmd, internals, logs}
}

describe('app pull', () => {
  let dir: string

  beforeEach(() => {
    interactive.value = false
    vi.mocked(confirm).mockReset()
    dir = mkdtempSync(join(tmpdir(), 'lps-app-pull-test-'))
    root = mkdtempSync(join(tmpdir(), 'lps-app-pull-root-'))
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
    rmSync(root, {force: true, recursive: true})
  })

  // The apps the site had at the last pull from here: only those become orphans.
  async function seen(...names: string[]): Promise<void> {
    await writeLastSeen(root, 'app', 'staging', {keys: names})
  }

  function localApp(folder: string, config: string): void {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, 'loopress.app.json'), config)
  }

  describe('localApps', () => {
    it('lists the local app dirs, the ones holding a loopress.app.json', async () => {
      for (const name of ['gone', 'kept']) {
        mkdirSync(join(dir, name), {recursive: true})
        writeFileSync(join(dir, name, 'loopress.app.json'), '{}')
      }

      mkdirSync(join(dir, 'stray'), {recursive: true})
      const {internals} = makeCmd([dir])

      expect(Object.fromEntries(await internals.localApps(dir))).toEqual({gone: 'gone', kept: 'kept'})
    })

    it('returns nothing when the apps directory does not exist', async () => {
      const {internals} = makeCmd([dir])

      expect((await internals.localApps(join(dir, 'missing'))).size).toBe(0)
    })
  })

  describe('run', () => {
    it('writes each committed app to <name>/dist plus a loopress.app.json, and skips uncommitted ones', async () => {
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {
        get: remote(
          [
            {committed: true, name: 'search'},
            {committed: false, name: 'half-pushed'},
          ],
          {search: {'assets/app.js': 'export const v = 1', 'index.html': '<!doctype html>'}},
        ),
      }

      const result = await cmd.run()

      expect(readFileSync(join(dir, 'search', 'dist', 'assets', 'app.js'), 'utf8')).toBe('export const v = 1')
      expect(readJson(dir, 'search', 'loopress.app.json')).toEqual({
        assetsDir: 'dist',
        mountSelector: '#loopress-app-search',
        name: 'search',
        routing: 'hash',
      })
      expect(existsSync(join(dir, 'half-pushed'))).toBe(false)
      expect(result).toMatchObject({pulled: [{files: 2, name: 'search'}], status: 'success'})
    })

    it('keeps the local assetsDir and entry, and pulls the files into that assetsDir', async () => {
      mkdirSync(join(dir, 'engine'), {recursive: true})
      writeFileSync(
        join(dir, 'engine', 'loopress.app.json'),
        JSON.stringify({assetsDir: 'dist/app', entry: {scripts: ['engine.js'], styles: []}}),
      )
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'engine'}], {engine: {'engine.js': 'run()'}})}

      await cmd.run()

      expect(readFileSync(join(dir, 'engine', 'dist', 'app', 'engine.js'), 'utf8')).toBe('run()')
      expect(readJson(dir, 'engine', 'loopress.app.json')).toEqual({
        assetsDir: 'dist/app',
        entry: {scripts: ['engine.js'], styles: []},
        mountSelector: '#loopress-app-engine',
        name: 'engine',
        routing: 'hash',
      })
    })

    describe('the entry of an app with none in its local config', () => {
      const html = '<link rel="stylesheet" href="./app.css"><script type="module" src="./app.js"></script>'
      const explicit = {scripts: ['main.js'], styles: []}

      // One app, `search`, whose manifest holds this entry and the hashes of `built`. `served`: what the site gives back.
      function siteWith(entry: unknown, built: Record<string, string>, served = built) {
        return vi.fn(async (path: string) => {
          if (path === 'loopress/v1/apps') return [{committed: true, name: 'search'}]
          if (path.endsWith('/manifest')) {
            const files = Object.entries(built).map(([file, content]) => ({path: file, sha256: sha256(content), size: content.length}))
            return {buildId: 'b1', entry, files, mountSelector: '#app', name: 'search', routing: 'hash'}
          }

          return {content: b64(served[decodeURIComponent(path.split('path=', 2)[1] ?? '')] ?? '')}
        })
      }

      async function pulledEntry(get: ReturnType<typeof siteWith>): Promise<unknown> {
        const {cmd, internals} = makeCmd([dir])
        internals.wpClient = {get}
        await cmd.run()
        return (readJson(dir, 'search', 'loopress.app.json') as {entry?: unknown}).entry
      }

      it.each([
        ['written when the build has no index.html', explicit, {'main.js': 'x'}, explicit],
        ['written when index.html declares another one', explicit, {'index.html': html, 'main.js': 'x'}, explicit],
        ['left out when index.html declares the same one', {scripts: ['app.js'], styles: ['app.css']}, {'index.html': html}, undefined],
      ])('is %s', async (_case, entry, built: Record<string, string>, expected) => {
        expect(await pulledEntry(siteWith(entry, built))).toEqual(expected)
      })

      it('is left out when index.html was edited on the server', async () => {
        expect(await pulledEntry(siteWith({scripts: ['app.js'], styles: ['app.css']}, {'index.html': html}, {'index.html': 'edited'}))).toBeUndefined()
      })

      it('reads the index.html already on disk, and downloads it again when it is another build', async () => {
        mkdirSync(join(dir, 'search', 'dist'), {recursive: true})
        writeFileSync(join(dir, 'search', 'dist', 'index.html'), html)
        const same = siteWith(explicit, {'index.html': html})
        expect(await pulledEntry(same)).toEqual(explicit)
        expect(same).not.toHaveBeenCalledWith(expect.stringContaining('/asset?'))

        rmSync(join(dir, 'search', 'loopress.app.json'))
        writeFileSync(join(dir, 'search', 'dist', 'index.html'), 'older build')
        expect(await pulledEntry(siteWith(explicit, {'index.html': html}))).toEqual(explicit)
      })
    })

    it('writes an app into the folder that declares its name', async () => {
      localApp('folder', '{"name": "renamed"}')
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'renamed'}], {renamed: {'app.js': 'run()'}})}

      await cmd.run()

      expect(readFileSync(join(dir, 'folder', 'dist', 'app.js'), 'utf8')).toBe('run()')
      expect(readJson(dir, 'folder', 'loopress.app.json')).toMatchObject({name: 'renamed'})
      expect(existsSync(join(dir, 'renamed'))).toBe(false)
      expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('not on the site yet'))
    })

    it('removes the folder that declares an app the site no longer has', async () => {
      await seen('renamed')
      localApp('folder', '{"name": "renamed"}')
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {get: remote([], {})}

      expect((await cmd.run()).orphans).toEqual(['folder'])
      expect(existsSync(join(dir, 'folder'))).toBe(false)
    })

    it('refuses, and writes nothing, when the assets of an app would go into a folder the pull removes', async () => {
      await seen('renamed', 'retired')
      localApp('folder', '{"name": "renamed", "assetsDir": "../retired/dist"}')
      localApp('retired', '{}')
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'renamed'}], {renamed: {'app.js': 'run()'}})}

      await expect(cmd.run()).rejects.toThrow('into the folder retired')

      expect(existsSync(join(dir, 'retired', 'dist'))).toBe(false)
      expect(existsSync(join(dir, 'retired', 'loopress.app.json'))).toBe(true)
    })

    it.each([
      ['two folders declare the same name', 'renamed', '{}', 'Several app folders declare the same name: "renamed" (folder, renamed).'],
      ['the folder it would use holds another app', 'search', '{"name": "other"}', 'the folder search holds the app "other"'],
    ])('refuses, and writes nothing, when %s', async (_case, second, config, message) => {
      localApp('folder', '{"name": "renamed"}')
      localApp(second, config)
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'renamed'}, {committed: true, name: 'search'}], {renamed: {'app.js': 'run()'}, search: {'app.js': 'run()'}})}

      await expect(cmd.run()).rejects.toThrow(message)

      expect(existsSync(join(dir, 'folder', 'dist'))).toBe(false)
      expect(readFileSync(join(dir, second, 'loopress.app.json'), 'utf8')).toBe(config)
    })

    // A link stands for the case-insensitive filesystem, where `search` opens the folder `SEARCH`.
    it('refuses, and writes nothing, when the folder it would use is another spelling of one that holds another app', async () => {
      localApp('held', '{"name": "other"}')
      symlinkSync(join(dir, 'held'), join(dir, 'search'), 'junction')
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'other'}, {committed: true, name: 'search'}], {other: {'app.js': 'run()'}, search: {'app.js': 'run()'}})}

      await expect(cmd.run()).rejects.toThrow('the folder search holds the app "other"')

      expect(existsSync(join(dir, 'held', 'dist'))).toBe(false)
      expect(readFileSync(join(dir, 'held', 'loopress.app.json'), 'utf8')).toBe('{"name": "other"}')
    })

    it('refuses, and writes nothing, when two apps would write different bytes into one file', async () => {
      localApp('folder', '{"name": "renamed", "assetsDir": "../search/dist"}')
      const {cmd, internals} = makeCmd([dir])
      const built: Record<string, Record<string, string>> = {renamed: {'app.js': 'one()'}, search: {'app.js': 'two()'}}
      const site = remote([{committed: true, name: 'renamed'}, {committed: true, name: 'search'}], built)
      internals.wpClient = {
        get: vi.fn(async (path: string) => {
          const answer = (await site(path)) as {files?: Array<{path: string; sha256: string}>; name?: string}
          for (const file of answer.files ?? []) file.sha256 = sha256(built[answer.name ?? '']?.[file.path] ?? '')
          return answer
        }),
      }

      await expect(cmd.run()).rejects.toThrow('several apps would write search/dist/app.js')

      expect(existsSync(join(dir, 'search'))).toBe(false)
    })

    it('keeps the crossOrigin the site reports, so a later push does not drop it', async () => {
      const {cmd, internals} = makeCmd([dir])
      const get = remote([{committed: true, name: 'search'}], {search: {'index.html': '<!doctype html>'}})
      internals.wpClient = {
        get: vi.fn(async (path: string) => {
          const res = await get(path)
          return path.endsWith('/manifest') && !Array.isArray(res) ? {...res, crossOrigin: 'same-origin'} : res
        }),
      }

      await cmd.run()

      expect(readJson(dir, 'search', 'loopress.app.json')).toMatchObject({
        crossOrigin: 'same-origin',
      })
    })

    it('writes nothing on a dry run and reports what it would pull', async () => {
      const {cmd, internals, logs} = makeCmd([dir], true)
      internals.wpClient = {
        get: remote([{committed: true, name: 'search'}], {search: {'index.html': '<!doctype html>'}}),
      }

      const result = await cmd.run()

      expect(existsSync(join(dir, 'search'))).toBe(false)
      expect(logs.log).toHaveBeenCalledWith(`[dry-run] Would pull 1 app to ${dir}`)
      expect(result.status).toBe('dry-run')
    })

    it('removes a local app that no longer exists on the remote', async () => {
      await seen('obsolete')
      mkdirSync(join(dir, 'obsolete'), {recursive: true})
      writeFileSync(join(dir, 'obsolete', 'loopress.app.json'), '{}')
      const {cmd, internals} = makeCmd([dir])
      internals.yes = true
      internals.wpClient = {
        get: remote([{committed: true, name: 'search'}], {search: {'index.html': '<!doctype html>'}}),
      }

      const result = await cmd.run()

      expect(existsSync(join(dir, 'obsolete'))).toBe(false)
      expect(result.orphans).toEqual(['obsolete'])
    })

    it('reports the would-remove orphans line on a dry run, pluralized', async () => {
      await seen('obsolete-a', 'obsolete-b')
      mkdirSync(join(dir, 'obsolete-a'), {recursive: true})
      writeFileSync(join(dir, 'obsolete-a', 'loopress.app.json'), '{}')
      mkdirSync(join(dir, 'obsolete-b'), {recursive: true})
      writeFileSync(join(dir, 'obsolete-b', 'loopress.app.json'), '{}')
      const {cmd, internals, logs} = makeCmd([dir], true)
      internals.wpClient = {get: remote([], {})}

      await cmd.run()

      expect(logs.log).toHaveBeenCalledWith(`[dry-run] Would remove 2 local apps: obsolete-a, obsolete-b`)
    })

    it('does not log a would-remove line on a dry run when there are no orphans', async () => {
      const {cmd, internals, logs} = makeCmd([dir], true)
      internals.wpClient = {get: remote([], {})}

      await cmd.run()

      expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Would remove'))
    })

    it('keeps the app when the interactive removal confirmation is declined', async () => {
      await seen('obsolete')
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(false)
      mkdirSync(join(dir, 'obsolete'), {recursive: true})
      writeFileSync(join(dir, 'obsolete', 'loopress.app.json'), '{}')
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([], {})}

      const result = await cmd.run()

      expect(existsSync(join(dir, 'obsolete'))).toBe(true)
      expect(result.orphans).toEqual(['obsolete'])
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Kept 1 local app'))
    })

    it('removes the app and logs (not warns) when the interactive confirmation is accepted', async () => {
      await seen('obsolete')
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      mkdirSync(join(dir, 'obsolete'), {recursive: true})
      writeFileSync(join(dir, 'obsolete', 'loopress.app.json'), '{}')
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([], {})}

      await cmd.run()

      expect(existsSync(join(dir, 'obsolete'))).toBe(false)
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Removed 1 local app'))
      expect(logs.warn).not.toHaveBeenCalled()
    })

    it('warns (not logs) when removing without a prompt outside a TTY', async () => {
      await seen('obsolete')
      mkdirSync(join(dir, 'obsolete'), {recursive: true})
      writeFileSync(join(dir, 'obsolete', 'loopress.app.json'), '{}')
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([], {})}

      await cmd.run()

      expect(existsSync(join(dir, 'obsolete'))).toBe(false)
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('Removed 1 local app'))
    })
    it('logs where it pulls from and to, each app, and the total; the config ends with a newline', async () => {
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'search'}], {search: {'assets/app.js': 'x', 'index.html': 'y'}})}

      await cmd.run()

      expect(logs.log.mock.calls.filter(([line]) => !String(line).startsWith('Not in a Git repository'))).toEqual([
        ['Pulling apps from https://staging.acme.com'],
        [`Apps path: ${dir}`],
        ['  search: 2 files (build abc123)'],
        [`Pulled 1 app to ${dir}`],
      ])
      expect(readFileSync(join(dir, 'search', 'loopress.app.json'), 'utf8')).toMatch(/\}\n$/u)
    })

    it('returns every committed app with no file count on a dry run', async () => {
      const {cmd, internals} = makeCmd([dir], true)
      internals.wpClient = {get: remote([{committed: true, name: 'search'}, {committed: true, name: 'shop'}], {})}

      expect(await cmd.run()).toEqual({
        orphans: [],
        pulled: [
          {files: 0, name: 'search'},
          {files: 0, name: 'shop'},
        ],
        status: 'dry-run',
      })
    })

    it('fails on an apps path that cannot be listed for a reason other than its absence', async () => {
      writeFileSync(join(dir, 'not-a-dir'), '')
      const {cmd, internals} = makeCmd([join(dir, 'not-a-dir')])
      internals.wpClient = {get: remote([], {})}

      await expect(cmd.run()).rejects.toThrow(/ENOTDIR/u)
    })

    it('keeps an app the site never had, listed as not on the site yet', async () => {
      mkdirSync(join(dir, 'local-only'), {recursive: true})
      writeFileSync(join(dir, 'local-only', 'loopress.app.json'), '{}')
      await seen('search')
      const {cmd, internals, logs} = makeCmd([dir])
      internals.yes = true
      internals.wpClient = {get: remote([], {})}

      const result = await cmd.run()

      expect(existsSync(join(dir, 'local-only'))).toBe(true)
      expect(result.orphans).toEqual([])
      expect(logs.log).toHaveBeenCalledWith('Kept 1 local app not on the site yet: local-only')
    })

    it('records the apps the site holds, the next pull\'s orphans', async () => {
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'search'}], {search: {'index.html': '<!doctype html>'}})}

      await cmd.run()

      expect(readJson(root, '.loopress', 'last-seen', 'app', 'staging.json')).toMatchObject({keys: ['search']})
    })

    it('fetches only the assets whose SHA-256 differs from the local file', async () => {
      mkdirSync(join(dir, 'search', 'dist'), {recursive: true})
      writeFileSync(join(dir, 'search', 'dist', 'index.html'), 'same')
      writeFileSync(join(dir, 'search', 'loopress.app.json'), '{}')
      const get = remote([{committed: true, name: 'search'}], {search: {'app.js': 'new', 'index.html': 'same'}})
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {
        get: vi.fn(async (path: string) => {
          const answer = (await get(path)) as {files?: Array<{path: string; sha256: string}>}
          // index.html as it is on disk: 'same'.
          for (const file of answer.files ?? []) if (file.path === 'index.html') file.sha256 = '0967115f2813a3541eaef77de9d9d5773f1c0c04314b0bbfe4ff3b3b1c55b5d5'
          return answer
        }),
      }

      await cmd.run()

      const assets = internals.wpClient.get.mock.calls.map(([path]) => String(path)).filter((path) => path.includes('/asset?'))
      expect(assets).toEqual(['loopress/v1/apps/search/asset?path=app.js'])
      expect(readFileSync(join(dir, 'search', 'dist', 'app.js'), 'utf8')).toBe('new')
    })

    it('removes the files of another build, in the build folder only', async () => {
      mkdirSync(join(dir, 'search', 'build', 'assets'), {recursive: true})
      mkdirSync(join(dir, 'search', 'src'))
      writeFileSync(join(dir, 'search', 'loopress.app.json'), '{"assetsDir": "./build/"}')
      writeFileSync(join(dir, 'search', 'src', 'main.ts'), 'source')
      writeFileSync(join(dir, 'search', 'build', 'assets', 'old.js'), 'old')
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'search'}], {search: {'assets/new.js': 'new'}})}

      await cmd.run()

      expect(existsSync(join(dir, 'search', 'build', 'assets', 'old.js'))).toBe(false)
      expect(readFileSync(join(dir, 'search', 'build', 'assets', 'new.js'), 'utf8')).toBe('new')
      expect(readFileSync(join(dir, 'search', 'src', 'main.ts'), 'utf8')).toBe('source')
      expect(logs.log).toHaveBeenCalledWith('Removed 1 file the build on the site does not have: search/build/assets/old.js')
    })

    it('keeps the build files on disk when an asset download fails', async () => {
      mkdirSync(join(dir, 'search', 'dist'), {recursive: true})
      writeFileSync(join(dir, 'search', 'dist', 'a.js'), 'old a')
      writeFileSync(join(dir, 'search', 'dist', 'b.js'), 'old b')
      const {cmd, internals} = makeCmd([dir])
      const get = remote([{committed: true, name: 'search'}], {search: {'a.js': 'new a', 'b.js': 'new b'}})
      internals.wpClient = {get: vi.fn(async (path: string) => {
        if (path.includes('/asset?')) throw new Error('download failed')
        return get(path)
      })}

      await expect(cmd.run()).rejects.toThrow('download failed')

      expect(readFileSync(join(dir, 'search', 'dist', 'a.js'), 'utf8')).toBe('old a')
      expect(readFileSync(join(dir, 'search', 'dist', 'b.js'), 'utf8')).toBe('old b')
    })

    it.each([
      ['the app folder itself', '.', 'search/main.ts', {'new.js': 'new'}],
      ['a folder outside the app', '../shared', 'shared/main.ts', {'new.js': 'new'}],
      ['a build the site lists no file of', 'dist', 'search/dist/main.js', {}],
    ])('removes nothing from %s', async (_case, assetsDir, kept, files: Record<string, string>) => {
      mkdirSync(join(dir, 'search', 'dist'), {recursive: true})
      mkdirSync(join(dir, 'shared'))
      writeFileSync(join(dir, 'search', 'loopress.app.json'), JSON.stringify({assetsDir}))
      writeFileSync(join(dir, kept), 'mine')
      const {cmd, internals} = makeCmd([dir])
      internals.wpClient = {get: remote([{committed: true, name: 'search'}], {search: files})}

      await cmd.run()

      expect(readFileSync(join(dir, kept), 'utf8')).toBe('mine')
    })

    it('asks nothing when no local app is left over', async () => {
      interactive.value = true
      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([], {})}

      await cmd.run()

      expect(confirm).not.toHaveBeenCalled()
      expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Removed'))
    })

    it('names every leftover app in the prompt, accepted by default', async () => {
      await seen('old-a', 'old-b')
      interactive.value = true
      vi.mocked(confirm).mockResolvedValueOnce(true)
      for (const name of ['old-a', 'old-b']) {
        mkdirSync(join(dir, name), {recursive: true})
        writeFileSync(join(dir, name, 'loopress.app.json'), '{}')
      }

      const {cmd, internals, logs} = makeCmd([dir])
      internals.wpClient = {get: remote([], {})}

      await cmd.run()

      expect(confirm).toHaveBeenCalledWith({default: true, message: 'Remove 2 local apps no longer on WordPress: old-a, old-b?'})
      expect(logs.log).toHaveBeenCalledWith('Removed 2 local apps no longer on WordPress: old-a, old-b')
    })
  })
})
