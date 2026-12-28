 
import {confirm} from '@inquirer/prompts'
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {writeLastSeen} from '../../../src/adapters/state/last-seen.js'
import List from '../../../src/commands/block/list.js'
import Pull from '../../../src/commands/block/pull.js'
import Push from '../../../src/commands/block/push.js'
import Rm from '../../../src/commands/block/rm.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('../../../src/utils/ci.js', () => ({isCi: () => Boolean(process.env.CI), isKnownCiProvider: () => true}))
vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))
vi.mock('../../../src/adapters/state/snapshot-store.js', async (importOriginal) => ({...(await importOriginal<Record<string, unknown>>()), writeSnapshot: vi.fn().mockResolvedValue('1')}))

const interactive = vi.hoisted(() => ({value: false}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: () => interactive.value}))

type Internals = {
  dryRun: boolean
  localConfig: Record<string, unknown>
  overwrite: boolean
  recordSuccess: () => Promise<void>
  siteConfig: EnvironmentConfig
  wpClient: Record<string, ReturnType<typeof vi.fn>>
  yes: boolean
}

const blockFiles = (slug: string) => ({'block.json': JSON.stringify({name: `loopress/${slug}`}), 'render.php': '<p>hi</p>\n'})

let dir: string
const write = (path: string, content: string): void => {
  mkdirSync(dirname(join(dir, path)), {recursive: true})
  writeFileSync(join(dir, path), content)
}

function setup<T extends {run(): Promise<unknown>}>(Command: new (argv: string[], config: typeof fakeOclifConfig) => T, argv: string[], wp: Record<string, ReturnType<typeof vi.fn>>, options: {dryRun?: boolean; yes?: boolean} = {}) {
  const cmd = new Command(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd as never)
  const internals = cmd as unknown as Internals
  internals.dryRun = options.dryRun ?? false
  internals.yes = options.yes ?? false
  internals.overwrite = true
  internals.localConfig = {rootDir: dir}
  internals.siteConfig = makeEnv('staging', 'https://staging.acme.com')
  internals.wpClient = wp
  internals.recordSuccess = async () => {}
  return {cmd, logs}
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lps-block-'))
  interactive.value = false
  vi.mocked(confirm).mockReset()
})

afterEach(() => {
  rmSync(dir, {force: true, recursive: true})
})

describe('block list', () => {
  it('says when there is none', async () => {
    const {cmd, logs} = setup(List, [], {get: vi.fn().mockResolvedValue([])})
    expect(await cmd.run()).toEqual([])
    expect(logs.log).toHaveBeenCalledWith('No dynamic blocks found')
  })

  it('lists each block with its files, load error and render error', async () => {
    const wp = {
      get: vi.fn().mockResolvedValue([
        {files: blockFiles('a'), slug: 'a'},
        {error: 'bad json', files: {'block.json': '{}'}, runtimeError: {at: 'now', message: 'boom'}, slug: 'b'},
      ]),
    }
    const {cmd, logs} = setup(List, [], wp)
    await cmd.run()
    expect(wp.get).toHaveBeenCalledWith('loopress/v1/block-files')
    expect(logs.log.mock.calls.map(([line]) => line)).toEqual([
      'Found 2 blocks:',
      '  loopress/a  (block.json, render.php)',
      '  loopress/b  (block.json)  not registered: bad json',
      '    render.php threw, last at now: boom',
    ])
  })
})

describe('block rm', () => {
  const del = () => ({delete: vi.fn().mockResolvedValue({}), get: vi.fn().mockResolvedValue([]), post: vi.fn().mockResolvedValue({})})

  it('refuses a bad slug', async () => {
    await expect(setup(Rm, ['Bad_Slug'], del()).cmd.run()).rejects.toThrow('Invalid block slug "Bad_Slug": lowercase letters, digits and hyphens, starting with a letter.')
  })

  it('warns about the files still placing the block, and removes nothing on a dry run', async () => {
    write('pages/home.html', '<!-- wp:loopress/hero /-->')
    write('pages/other.html', '<!-- wp:loopress/hero-two /-->')
    const wp = del()
    wp.get.mockResolvedValue([{files: {}, slug: 'hero'}])
    const {cmd, logs} = setup(Rm, ['hero'], wp, {dryRun: true})
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const result = await cmd.run()
    cwd.mockRestore()
    expect(result).toEqual({references: [join('pages', 'home.html')], removed: false, slug: 'hero', status: 'dry-run'})
    expect(logs.warn).toHaveBeenCalledWith(`loopress/hero is still used in ${join('pages', 'home.html')}: it will render nothing there.`)
    expect(logs.log).toHaveBeenCalledWith('[dry-run] Would remove loopress/hero from https://staging.acme.com')
    expect(wp.delete).not.toHaveBeenCalled()
  })

  it('needs --yes when it cannot ask', async () => {
    await expect(setup(Rm, ['hero'], del()).cmd.run()).rejects.toThrow('Removing loopress/hero needs confirmation. Re-run with --yes.')
  })

  it('asks, and aborts on no', async () => {
    interactive.value = true
    vi.mocked(confirm).mockResolvedValue(false)
    const wp = del()
    const {cmd, logs} = setup(Rm, ['hero'], wp)
    expect(await cmd.run()).toEqual({references: [], removed: false, slug: 'hero', status: 'aborted'})
    expect(confirm).toHaveBeenCalledWith({default: false, message: 'Remove loopress/hero from https://staging.acme.com?'})
    expect(logs.log).toHaveBeenCalledWith('Aborted.')
    expect(wp.delete).not.toHaveBeenCalled()
  })

  it('deletes the block by slug', async () => {
    const wp = del()
    const {cmd} = setup(Rm, ['my-hero'], wp, {yes: true})
    expect(await cmd.run()).toEqual({references: [], removed: true, slug: 'my-hero', status: 'success'})
    expect(wp.delete).toHaveBeenCalledWith('loopress/v1/block-files?slug=my-hero')
  })

  it('says when the block is not on the site, and rethrows other errors', async () => {
    const wp = del()
    wp.delete.mockRejectedValue(new Error('x', {cause: {response: {body: JSON.stringify({code: 'rest_no_route', message: 'Unknown block "hero"'}), statusCode: 404}}}))
    await expect(setup(Rm, ['hero'], wp, {yes: true}).cmd.run()).rejects.toThrow()
    const other = del()
    other.delete.mockRejectedValue(new Error('server down'))
    await expect(setup(Rm, ['hero'], other, {yes: true}).cmd.run()).rejects.toThrow('server down')
  })
})

describe('block pull', () => {
  const remote = [{files: blockFiles('a'), slug: 'a'}]
  // The site had `gone` at the last pull from here: only such a block is an orphan.
  const seenGone = async () => writeLastSeen(dir, 'block', 'staging', {keys: ['a', 'gone']})

  it('writes each block as a folder and removes a local block the site no longer has', async () => {
    await seenGone()
    write('blocks/gone/block.json', '{"name":"loopress/gone"}')
    write('blocks/gone/render.php', '')
    write('blocks/a/stale.txt', 'old')
    const {cmd, logs} = setup(Pull, [join(dir, 'blocks')], {get: vi.fn().mockResolvedValue(remote)}, {yes: true})
    const result = await cmd.run()
    expect(result).toEqual({orphans: ['gone'], pulled: ['a'], status: 'success'})
    expect(readFileSync(join(dir, 'blocks/a/render.php'), 'utf8')).toBe('<p>hi</p>\n')
    expect(existsSync(join(dir, 'blocks/a/stale.txt'))).toBe(false)
    expect(existsSync(join(dir, 'blocks/gone'))).toBe(false)
    expect(logs.log.mock.calls.map(([line]) => line)).toEqual([
      'Pulling dynamic blocks from https://staging.acme.com',
      `Blocks path: ${join(dir, 'blocks')}`,
      `Removed 1 local block no longer on WordPress: gone`,
      `Pulled 1 block to ${join(dir, 'blocks')}`,
    ])
  })

  it('previews on a dry run and writes nothing', async () => {
    await seenGone()
    write('blocks/gone/block.json', '{"name":"loopress/gone"}')
    write('blocks/gone/render.php', '')
    const {cmd, logs} = setup(Pull, [join(dir, 'blocks')], {get: vi.fn().mockResolvedValue(remote)}, {dryRun: true})
    expect(await cmd.run()).toEqual({orphans: ['gone'], pulled: ['a'], status: 'dry-run'})
    expect(existsSync(join(dir, 'blocks/a'))).toBe(false)
    expect(existsSync(join(dir, 'blocks/gone'))).toBe(true)
    expect(logs.log).toHaveBeenCalledWith(`[dry-run] Would pull 1 block to ${join(dir, 'blocks')}`)
    expect(logs.log).toHaveBeenCalledWith('[dry-run] Would remove 1 local block no longer on WordPress: gone')
  })

  it('keeps the orphans when the user declines, and only warns when it could not ask', async () => {
    await seenGone()
    write('blocks/gone/block.json', '{"name":"loopress/gone"}')
    write('blocks/gone/render.php', '')
    interactive.value = true
    vi.mocked(confirm).mockResolvedValue(false)
    const first = setup(Pull, [join(dir, 'blocks')], {get: vi.fn().mockResolvedValue(remote)})
    await first.cmd.run()
    expect(confirm).toHaveBeenCalledWith({default: true, message: 'Remove 1 local block no longer on WordPress: gone?'})
    expect(first.logs.log).toHaveBeenCalledWith('Kept 1 local block no longer on WordPress: gone')
    expect(existsSync(join(dir, 'blocks/gone'))).toBe(true)

    interactive.value = false
    const second = setup(Pull, [join(dir, 'blocks')], {get: vi.fn().mockResolvedValue(remote)})
    await second.cmd.run()
    expect(second.logs.warn).toHaveBeenCalledWith('Removed 1 local block no longer on WordPress: gone')
    expect(existsSync(join(dir, 'blocks/gone'))).toBe(false)
  })

  it('keeps a block the site never had, created here and not pushed yet', async () => {
    write('blocks/mine/block.json', '{"name":"loopress/mine"}')
    write('blocks/mine/render.php', '')
    const {cmd, logs} = setup(Pull, [join(dir, 'blocks')], {get: vi.fn().mockResolvedValue(remote)}, {yes: true})
    expect(await cmd.run()).toEqual({orphans: [], pulled: ['a'], status: 'success'})
    expect(existsSync(join(dir, 'blocks/mine/block.json'))).toBe(true)
    expect(logs.log).toHaveBeenCalledWith('Kept 1 local block not on the site yet: mine')
  })

  // A file link needs a privilege Windows runners lack.
  it.skipIf(process.platform === 'win32')('replaces a link in a block folder with the file, never writes through it', async () => {
    write('elsewhere.php', 'mine')
    mkdirSync(join(dir, 'blocks/a'), {recursive: true})
    symlinkSync(join(dir, 'elsewhere.php'), join(dir, 'blocks/a/render.php'))
    const {cmd} = setup(Pull, [join(dir, 'blocks')], {get: vi.fn().mockResolvedValue(remote)}, {yes: true})
    await cmd.run()
    expect(readFileSync(join(dir, 'elsewhere.php'), 'utf8')).toBe('mine')
    expect(lstatSync(join(dir, 'blocks/a/render.php')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(dir, 'blocks/a/render.php'), 'utf8')).toBe('<p>hi</p>\n')
  })

  it('refuses an unsafe block before touching anything', async () => {
    write('blocks/keep/block.json', '{"name":"loopress/keep"}')
    write('blocks/keep/render.php', '')
    const {cmd} = setup(Pull, [join(dir, 'blocks')], {get: vi.fn().mockResolvedValue([{files: {'../evil.php': 'x'}, slug: 'a'}])}, {yes: true})
    await expect(cmd.run()).rejects.toThrow()
    expect(existsSync(join(dir, 'blocks/keep'))).toBe(true)
  })
})

describe('block push', () => {
  const put = () => ({get: vi.fn().mockResolvedValue([]), put: vi.fn().mockResolvedValue({})})

  it('puts each changed block and reports it', async () => {
    write('blocks/a/block.json', blockFiles('a')['block.json'])
    write('blocks/a/render.php', blockFiles('a')['render.php'])
    const wp = put()
    const {cmd, logs} = setup(Push, [join(dir, 'blocks')], wp)
    const result = await cmd.run()
    expect(result).toEqual({pushed: ['a'], status: 'success'})
    expect(wp.put).toHaveBeenCalledWith('loopress/v1/block-files', {files: expect.objectContaining({'render.php': '<p>hi</p>\n'}), slug: 'a'})
    expect(logs.log.mock.calls.map(([line]) => line)).toEqual([
      'Pushing dynamic blocks to https://staging.acme.com',
      `Blocks path: ${join(dir, 'blocks')}`,
      'Found 1 block to push',
      'All blocks pushed.',
    ])
  })

  it('skips a block the site already has as is', async () => {
    write('blocks/a/block.json', blockFiles('a')['block.json'])
    write('blocks/a/render.php', blockFiles('a')['render.php'])
    const wp = put()
    wp.get.mockResolvedValue([{files: {'block.json': blockFiles('a')['block.json'], 'render.php': blockFiles('a')['render.php']}, slug: 'a'}])
    const {cmd, logs} = setup(Push, [join(dir, 'blocks')], wp)
    expect(await cmd.run()).toEqual({pushed: [], status: 'success'})
    expect(wp.put).not.toHaveBeenCalled()
    expect(logs.log).toHaveBeenCalledWith('All blocks already up to date.')
  })

  it('previews on a dry run', async () => {
    write('blocks/a/block.json', blockFiles('a')['block.json'])
    write('blocks/a/render.php', blockFiles('a')['render.php'])
    const wp = put()
    const {cmd} = setup(Push, [join(dir, 'blocks')], wp, {dryRun: true})
    const result = (await cmd.run()) as {pushed: string[]; status: string}
    expect(result).toMatchObject({pushed: ['a'], status: 'dry-run'})
    expect(wp.put).not.toHaveBeenCalled()
  })

  it('stops on a block with problems', async () => {
    write('blocks/a/block.json', '{"name":"loopress/other"}')
    write('blocks/a/render.php', '')
    await expect(setup(Push, [join(dir, 'blocks')], put()).cmd.run()).rejects.toThrow('block.json "name" must be "loopress/a"')
  })

  it('fails the run when a block cannot be pushed', async () => {
    write('blocks/a/block.json', blockFiles('a')['block.json'])
    write('blocks/a/render.php', blockFiles('a')['render.php'])
    const wp = put()
    wp.put.mockRejectedValue(new Error('refused'))
    await expect(setup(Push, [join(dir, 'blocks')], wp).cmd.run()).rejects.toThrow('1 block failed to push.')
  })
})
