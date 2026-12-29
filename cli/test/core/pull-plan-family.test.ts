import {spawnSync} from 'cross-spawn'
import {Buffer} from 'node:buffer'
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import AcfPull from '../../src/commands/acf/pull.js'
import AppPull from '../../src/commands/app/pull.js'
import BlockPull from '../../src/commands/block/pull.js'
import ComposerPull from '../../src/commands/composer/pull.js'
import CptPull from '../../src/commands/cpt/pull.js'
import FormPull from '../../src/commands/form/pull.js'
import HookPull from '../../src/commands/hook/pull.js'
import MenuPull from '../../src/commands/menu/pull.js'
import MetaPull from '../../src/commands/meta/pull.js'
import OptionPull from '../../src/commands/option/pull.js'
import PatternPull from '../../src/commands/pattern/pull.js'
import PluginPull from '../../src/commands/plugin/pull.js'
import AggregatePull from '../../src/commands/pull.js'
import RolePull from '../../src/commands/role/pull.js'
import RoutePull from '../../src/commands/route/pull.js'
import SnippetPull from '../../src/commands/snippet/pull.js'
import TaxonomyPull from '../../src/commands/taxonomy/pull.js'
import ThemeStylePull from '../../src/commands/theme/style/pull.js'
import ThemeVersionPull from '../../src/commands/theme/version/pull.js'
import {answerThemes, makeCapabilities, stubCapabilities} from '../helpers/capabilities.js'
import {notFoundError} from '../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../helpers/oclif.js'
import {makeEnv} from '../helpers/project-fixtures.js'

// No terminal by default: only the test of a declined removal answers a prompt.
const terminal = vi.hoisted(() => ({confirm: vi.fn(), interactive: false}))
vi.mock('@inquirer/prompts', () => ({confirm: terminal.confirm}))
vi.mock('../../src/adapters/prompts/interactive.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isInteractive: () => terminal.interactive,
}))

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../helpers/listr.js')
  return createListrMock()
})

// Every pull that goes through pullDirectory, so through the one pull plan: the guard rules of
// #529 (an uncommitted file is never changed) and #625 (only the files the pull changes are
// refused) are checked once per resource, so dropping either from core/pull-plan.ts fails them all.
const FAMILY = {
  acf: AcfPull,
  cpt: CptPull,
  form: FormPull,
  hook: HookPull,
  menu: MenuPull,
  meta: MetaPull,
  pattern: PatternPull,
  role: RolePull,
  route: RoutePull,
  snippet: SnippetPull,
  taxonomy: TaxonomyPull,
}

// One item every resource can read: each takes the fields it knows.
const ITEM = {args: {label: 'One'}, content: '<?php\n', filename: 'one', id: 1, items: [], key: 'group_one', name: 'One', settings: {form_title: 'One'}, slug: 'one', type: 'php', warnings: []}

type Internals = {dryRun: boolean; localConfig: Record<string, unknown>; overwrite: boolean; siteConfig: unknown; wpClient: unknown; yes: boolean}

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {cwd, stdio: 'ignore'})
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed`)
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, {recursive: true, withFileTypes: true}).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

describe.each(Object.entries(FAMILY))('%s pull through the pull plan', (_name, Command) => {
  let root: string
  let dir: string
  let site: unknown[]

  async function pull(): Promise<void> {
    const cmd = new Command([dir], fakeOclifConfig)
    const internals = cmd as unknown as Internals
    internals.dryRun = false
    internals.overwrite = false
    internals.localConfig = {rootDir: root}
    internals.siteConfig = makeEnv('local', 'https://acme.com')
    internals.wpClient = {
      get: async () => site,
      post: async (_endpoint: string, body: {objects?: unknown}) => body.objects,
    }
    silenceLogs(cmd)
    await cmd.run()
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lps-pull-plan-family-'))
    dir = join(root, 'resource')
    site = [ITEM]
    git(root, 'init', '-q')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
    await pull()
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'pulled')
  })

  afterEach(() => {
    rmSync(root, {force: true, recursive: true})
  })

  it('refuses to change an uncommitted file, and writes nothing', async () => {
    const files = filesUnder(dir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) writeFileSync(file, 'edited\n')

    await expect(pull()).rejects.toThrow(/Refusing to pull over \d+ files? with uncommitted changes: .*Nothing was changed/u)
    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('edited\n')
  })

  // Git reports its root as a real path: a project reached through a symlink (macOS /tmp, a
  // Windows 8.3 short name) must still see its uncommitted files.
  it('refuses an uncommitted file reached through a symlinked path', async () => {
    const files = filesUnder(dir)
    for (const file of files) writeFileSync(file, 'edited\n')
    const linked = `${root}-link`
    symlinkSync(root, linked, 'junction')
    dir = join(linked, 'resource')

    try {
      await expect(pull()).rejects.toThrow(/Refusing to pull over/u)
    } finally {
      rmSync(linked, {force: true})
    }

    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('edited\n')
  })

  it('goes on when the uncommitted files are ones it leaves as they are', async () => {
    // Next to a pulled file: ACF pulls each type's own directory.
    const notes = join(dirname(filesUnder(dir)[0] ?? join(dir, 'x')), 'notes.txt')
    writeFileSync(notes, 'mine\n')

    await expect(pull()).resolves.not.toThrow()
    expect(readFileSync(notes, 'utf8')).toBe('mine\n')
  })

  it('asks again at the next pull about a file whose removal was declined', async () => {
    const files = filesUnder(dir).filter((file) => !file.endsWith('menu-locations.json'))
    site = []
    terminal.interactive = true
    try {
      terminal.confirm.mockResolvedValue(false)
      await pull()
      for (const file of files) expect(existsSync(file)).toBe(true)

      terminal.confirm.mockResolvedValue(true)
      await pull()
      for (const file of files) expect(existsSync(file)).toBe(false)
    } finally {
      terminal.interactive = false
    }
  })

  it('keeps an uncommitted orphan and goes on', async () => {
    // The menu locations file is rewritten, not an orphan: an uncommitted one is still refused.
    const files = filesUnder(dir).filter((file) => !file.endsWith('menu-locations.json'))
    for (const file of files) writeFileSync(file, 'edited\n')
    site = []

    await expect(pull()).resolves.not.toThrow()
    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('edited\n')

    // Still in the baseline: once committed, the next pull removes it.
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'edited')
    await pull()
    for (const file of files) expect(existsSync(file)).toBe(false)
  })
})

// The pulls that write named files (composer.json, loopress.json, one Global Styles file, the
// tracked options) through the same plan, with pullFiles as their apply.
const ACME_BLOCK_THEME = {_links: {'wp:user-global-styles': [{href: 'https://acme.com/wp-json/wp/v2/global-styles/7'}]}, status: 'active', stylesheet: 'acme', theme_supports: {'block-templates': true}}
const STYLES = {settings: {color: {palette: []}}, styles: {color: {text: '#000'}}}
const ROOT_FILES = {
  composer: {
    Command: ComposerPull,
    get: (path: string) => (path.endsWith('/json') ? {composerJson: '{"require": {"acme/lib": "^1.0"}}\n'} : {composerLock: '{"packages": []}\n'}),
    moved: (path: string) => (path.endsWith('/json') ? {composerJson: '{"require": {"acme/lib": "^2.0"}}\n'} : {composerLock: '{"packages": [1]}\n'}),
    pulled: ['composer.json', 'composer.lock'],
  },
  option: {
    Command: OptionPull,
    get: () => ({autoload: 'yes', name: 'blogname', value: 'Acme'}),
    moved: () => ({autoload: 'yes', name: 'blogname', value: 'Acme Inc'}),
    pulled: ['options/blogname.json'],
  },
  plugin: {
    Command: PluginPull,
    get: () => [{name: 'Akismet', plugin: 'akismet/akismet', plugin_uri: '', status: 'active', version: '5.3.3'}],
    moved: () => [{name: 'Akismet', plugin: 'akismet/akismet', plugin_uri: '', status: 'active', version: '5.4.0'}],
    pulled: ['loopress.json'],
  },
  'theme style': {
    Command: ThemeStylePull,
    get: async (path: string) => (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities' ? answerThemes(path, [ACME_BLOCK_THEME]) : STYLES),
    moved: async (path: string) => (path === 'wp/v2/themes' || path === 'loopress/v1/capabilities' ? answerThemes(path, [ACME_BLOCK_THEME]) : {...STYLES, styles: {color: {text: '#fff'}}}),
    pulled: ['theme/acme-global-styles.json'],
  },
  'theme version': {
    Command: ThemeVersionPull,
    get: () => [{status: 'active', stylesheet: 'acme', version: '1.0.0'}],
    moved: () => [{status: 'active', stylesheet: 'acme', version: '1.1.0'}],
    pulled: ['loopress.json'],
  },
}

describe.each(Object.entries(ROOT_FILES))('%s pull through the pull plan', (_name, {Command, get, moved, pulled}) => {
  let root: string
  let site: (path: string) => unknown

  async function pull(): Promise<void> {
    const cmd = new Command([], fakeOclifConfig)
    const internals = cmd as unknown as Internals
    internals.dryRun = false
    internals.overwrite = false
    internals.yes = true
    // Read back as `lps` does at startup: the plugins and themes pulls merge into it.
    // composer.json is read under `process.cwd()/rootDir`, every other path under rootDir alone.
    internals.localConfig = {...(JSON.parse(readFileSync(join(root, 'loopress.json'), 'utf8')) as Record<string, unknown>), rootDir: Command === ComposerPull ? '.' : root}
    internals.siteConfig = makeEnv('local', 'https://acme.com')
    internals.wpClient = {get: async (path: string) => site(path)}
    silenceLogs(cmd)
    await cmd.run()
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lps-pull-plan-root-'))
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    site = get
    writeFileSync(join(root, 'loopress.json'), '{"plugins": {"akismet": "5.0.0"}}\n')
    mkdirSync(join(root, 'options'))
    writeFileSync(join(root, 'options', 'blogname.json'), '{"autoload": "yes", "name": "blogname", "value": "Old"}\n')
    git(root, 'init', '-q')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'init')
    await pull()
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'pulled')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, {force: true, recursive: true})
  })

  it('refuses to change an uncommitted file, and writes nothing', async () => {
    // Still valid JSON saying the same, so still read as before: the site moved on, the pull rewrites it.
    const edited = pulled.map((file) => `${readFileSync(join(root, file), 'utf8')} \n`)
    for (const [index, file] of pulled.entries()) writeFileSync(join(root, file), edited[index] ?? '')
    site = moved

    await expect(pull()).rejects.toThrow(/Refusing to pull over \d+ files? with uncommitted changes: .*Nothing was changed/u)
    expect(pulled.map((file) => readFileSync(join(root, file), 'utf8'))).toEqual(edited)
  })

  it('goes on when the uncommitted files are ones it leaves as they are', async () => {
    // Untracked, so uncommitted, with the bytes the pull would write.
    git(root, 'rm', '-q', '--cached', ...pulled)
    const before = pulled.map((file) => readFileSync(join(root, file), 'utf8'))

    await expect(pull()).resolves.not.toThrow()
    expect(pulled.map((file) => readFileSync(join(root, file), 'utf8'))).toEqual(before)
  })
})

describe('option pull orphans', () => {
  let root: string
  let site: (path: string) => unknown

  async function pull(): Promise<void> {
    const cmd = new OptionPull([], fakeOclifConfig)
    const internals = cmd as unknown as Internals
    internals.dryRun = false
    internals.overwrite = false
    internals.yes = true
    internals.localConfig = {rootDir: root}
    internals.siteConfig = makeEnv('local', 'https://acme.com')
    internals.wpClient = {get: async (path: string) => site(path)}
    silenceLogs(cmd)
    await cmd.run()
  }

  const gone = async () => {
    throw notFoundError()
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lps-pull-plan-option-'))
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    mkdirSync(join(root, 'options'))
    for (const name of ['blogname', 'mine']) writeFileSync(join(root, 'options', `${name}.json`), `{"autoload": "yes", "name": "${name}", "value": "Old"}\n`)
    git(root, 'init', '-q')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'init')
    site = (path) => ({autoload: 'yes', name: path.split('/').at(-1), value: 'Acme'})
    await pull()
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'pulled')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, {force: true, recursive: true})
  })

  it('removes an option the site had and no longer has, keeps one with uncommitted changes', async () => {
    writeFileSync(join(root, 'options', 'mine.json'), '{"autoload": "yes", "name": "mine", "value": "edited"}\n')
    site = gone

    await expect(pull()).resolves.not.toThrow()
    expect(existsSync(join(root, 'options', 'blogname.json'))).toBe(false)
    expect(readFileSync(join(root, 'options', 'mine.json'), 'utf8')).toBe('{"autoload": "yes", "name": "mine", "value": "edited"}\n')
  })

  it('never removes an option the site never had', async () => {
    writeFileSync(join(root, 'options', 'local_only.json'), '{"autoload": "yes", "name": "local_only", "value": "x"}\n')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'local')
    site = async (path) => (path.includes('local_only') ? gone() : {autoload: 'yes', name: path.split('/').at(-1), value: 'Acme'})

    await expect(pull()).resolves.not.toThrow()
    expect(existsSync(join(root, 'options', 'local_only.json'))).toBe(true)
  })
})

// The pulls whose items are folders (one per block, one per app): an orphan is a folder, which
// holds local work when any file in it does.
const FOLDERS = {
  app: {
    Command: AppPull,
    site: (present: boolean, version: string) => async (path: string) => {
      if (path === 'loopress/v1/apps') return present ? [{committed: true, name: 'one'}] : []
      if (path.endsWith('/manifest')) return {buildId: version, entry: {scripts: [], styles: []}, files: [{path: 'index.html', sha256: version, size: 1}], mountSelector: `#app-${version}`, name: 'one', routing: 'hash'}
      return {content: Buffer.from(`<p>${version}</p>`).toString('base64')}
    },
  },
  block: {
    Command: BlockPull,
    site: (present: boolean, version: string) => async () => (present ? [{files: {'block.json': `{"name":"loopress/one","version":"${version}"}`, 'render.php': '<?php\n'}, slug: 'one'}] : []),
  },
}

describe.each(Object.entries(FOLDERS))('%s pull through the pull plan', (_name, {Command, site}) => {
  let root: string
  let dir: string
  let get: (path: string) => Promise<unknown>

  async function pull(): Promise<void> {
    const cmd = new Command([dir], fakeOclifConfig)
    const internals = cmd as unknown as Internals
    internals.dryRun = false
    internals.overwrite = false
    internals.yes = true
    internals.localConfig = {rootDir: root}
    internals.siteConfig = makeEnv('local', 'https://acme.com')
    internals.wpClient = {get}
    silenceLogs(cmd)
    await cmd.run()
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lps-pull-plan-folder-'))
    dir = join(root, 'resource')
    get = site(true, '1')
    git(root, 'init', '-q')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
    await pull()
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'pulled')
  })

  afterEach(() => {
    rmSync(root, {force: true, recursive: true})
  })

  it('refuses to change an uncommitted file, and writes nothing', async () => {
    // Not the app's loopress.app.json: the pull reads it, it must stay JSON.
    const files = filesUnder(join(dir, 'one')).filter((file) => !file.endsWith('loopress.app.json'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) writeFileSync(file, 'edited\n')
    get = site(true, '2')

    await expect(pull()).rejects.toThrow(/Refusing to pull over \d+ files? with uncommitted changes: .*Nothing was changed/u)
    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('edited\n')
  })

  it('goes on when the uncommitted files are ones it leaves as they are', async () => {
    const notes = join(dir, 'notes.txt')
    writeFileSync(notes, 'mine\n')
    get = site(true, '2')

    await expect(pull()).resolves.not.toThrow()
    expect(readFileSync(notes, 'utf8')).toBe('mine\n')
  })

  it('keeps an orphan folder with one uncommitted file, and removes it once committed', async () => {
    const [file] = filesUnder(join(dir, 'one'))
    writeFileSync(file ?? '', 'edited\n')
    get = site(false, '1')

    await expect(pull()).resolves.not.toThrow()
    expect(readFileSync(file ?? '', 'utf8')).toBe('edited\n')

    // Still in the baseline: once committed, the next pull removes it.
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'edited')
    await pull()
    expect(existsSync(join(dir, 'one'))).toBe(false)
  })

  it('never removes a folder the site never had', async () => {
    const mine = join(dir, 'mine')
    mkdirSync(mine)
    writeFileSync(join(mine, _name === 'app' ? 'loopress.app.json' : 'block.json'), '{"name": "loopress/mine"}')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'local')

    await expect(pull()).resolves.not.toThrow()
    expect(existsSync(mine)).toBe(true)
  })
})

// `lps pull` runs every target in a first pass that plans and writes nothing: a refusal in the
// last one stops the run before the first one writes.
describe('lps pull through the pull plans', () => {
  let root: string
  let composer: string
  let snippet: string

  const TARGETS: Record<string, typeof ComposerPull | typeof SnippetPull> = {'composer:pull': ComposerPull, 'snippet:pull': SnippetPull}

  async function wp(path: string): Promise<unknown> {
    if (path === 'loopress/v1/composer/json') return {composerJson: composer}
    if (path === 'loopress/v1/composer/lock') return {composerLock: '{"packages": []}\n'}
    return [{...ITEM, code: snippet, content: snippet}]
  }

  function setUp(cmd: unknown, argv: string[]): void {
    const internals = cmd as Internals
    internals.dryRun = argv.includes('--dry-run')
    internals.overwrite = argv.includes('--overwrite')
    internals.yes = true
    internals.localConfig = {rootDir: root}
    internals.siteConfig = makeEnv('local', 'https://acme.com')
    internals.wpClient = {get: wp}
    silenceLogs(cmd as never)
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lps-pull-plan-all-'))
    // An absolute rootDir instead of process.chdir(), which Stryker's worker-thread pool disallows.
    composer = '{"require": {"acme/lib": "^1.0"}}\n'
    writeFileSync(join(root, 'composer.json'), composer)
    snippet = '<?php // site\n'
    git(root, 'init', '-q')
    const first = new SnippetPull([], fakeOclifConfig)
    setUp(first, [])
    await first.run()
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'init')
    // Only the first and the last target run here, every other one has nothing to pull.
    vi.mocked(fakeOclifConfig.runCommand).mockImplementation(async (id: string, argv?: string[]) => {
      const Target = TARGETS[id]
      if (Target === undefined) return
      const cmd = new Target([], fakeOclifConfig)
      setUp(cmd, argv ?? [])
      await cmd.run()
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(fakeOclifConfig.runCommand).mockReset()
    rmSync(root, {force: true, recursive: true})
  })

  it('stops on an uncommitted file of the last target before the first target writes', async () => {
    const files = filesUnder(join(root, 'snippets'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) writeFileSync(file, 'edited\n')
    snippet = '<?php // moved\n'
    composer = '{"require": {"acme/lib": "^2.0"}}\n'
    const cmd = new AggregatePull([], fakeOclifConfig)
    stubCapabilities(cmd, makeCapabilities())
    setUp(cmd, [])

    await expect(cmd.run()).rejects.toThrow(/^snippets: Refusing to pull over \d+ files? with uncommitted changes/u)
    expect(readFileSync(join(root, 'composer.json'), 'utf8')).toBe('{"require": {"acme/lib": "^1.0"}}\n')
    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('edited\n')
  })

  it('pulls every target once none refuses', async () => {
    composer = '{"require": {"acme/lib": "^2.0"}}\n'
    const cmd = new AggregatePull([], fakeOclifConfig)
    stubCapabilities(cmd, makeCapabilities())
    setUp(cmd, [])

    await expect(cmd.run()).resolves.not.toThrow()
    expect(readFileSync(join(root, 'composer.json'), 'utf8')).toBe(composer)
  })
})
