import {Buffer} from 'node:buffer'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import {readLastSeen} from '../../../src/adapters/state/last-seen.js'
import {readSnapshot, recordToState} from '../../../src/adapters/state/snapshot-store.js'
import Push from '../../../src/commands/hook/push.js'
import {compareStates, type ResourceState} from '../../../src/core/diff-state.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {sha256} from '../../helpers/sha256.js'

type HookFile = {
  content: string
  filename: string
}

type BatchPushResult = {
  files: Array<{filename: string; public?: boolean; syntax_check?: 'skipped'; warnings?: string[]}>
  pruned: string[]
}

type PushWithLoadFiles = {loadFiles(path: string): Promise<HookFile[]>}
type PushWithValidateFileLocally = {
  failedCount: number
  validateFileLocally(file: HookFile, task?: {output: string}): void
}
type PushWithPushBatch = {
  pushBatch(
    files: HookFile[],
    pruneList: string[],
    beforeState: ResourceState | undefined,
  ): Promise<{pruned: string[]; pushed: string[]; warnings: string[]}>
  siteConfig: EnvironmentConfig
  wpClient: {post: ReturnType<typeof vi.fn>}
}

async function loadFiles(path: string): Promise<HookFile[]> {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  return (cmd as unknown as PushWithLoadFiles).loadFiles(path)
}

describe('hook push', () => {
  describe('loadFiles', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-hook-push-test-'))
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    it('reads every .php file with its content and filename without extension', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\nfinal class Hello {}\n')
      writeFileSync(join(dir, 'hello-world.php'), '<?php\nfinal class HelloWorld {}\n')

      const files = await loadFiles(dir)

      files.sort((a, b) => a.filename.localeCompare(b.filename))
      expect(files).toEqual([
        {content: '<?php\nfinal class Hello {}\n', filename: 'hello'},
        {content: '<?php\nfinal class HelloWorld {}\n', filename: 'hello-world'},
      ])
    })

    it('ignores non-.php files in the directory', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php')
      writeFileSync(join(dir, 'README.md'), '# notes')
      writeFileSync(join(dir, '.DS_Store'), '')

      const files = await loadFiles(dir)

      expect(files).toHaveLength(1)
      expect(files[0]?.filename).toBe('hello')
    })

    it('returns an empty array when the directory does not exist yet', async () => {
      const files = await loadFiles(join(dir, 'does-not-exist'))

      expect(files).toEqual([])
    })

    it('reads a file nested in a subdirectory, filename using forward slashes', async () => {
      mkdirSync(join(dir, 'content'), {recursive: true})
      writeFileSync(join(dir, 'content', 'filters.php'), '<?php')

      const files = await loadFiles(dir)

      expect(files).toEqual([{content: '<?php', filename: 'content/filters'}])
    })
  })

  describe('validateFileLocally', () => {
    const file: HookFile = {content: '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n', filename: 'hello'}

    it('accepts a well-formed file and reports it in task.output', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const task = {output: ''}

      ;(cmd as unknown as PushWithValidateFileLocally).validateFileLocally(file, task)

      expect(task.output).toBe('Validated: hello')
    })

    it('rejects a filename the server route would never match', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const task = {output: ''}
      const invalidFile: HookFile = {content: '<?php', filename: 'WITH_MAJ_HOOK'}

      expect(() => { (cmd as unknown as PushWithValidateFileLocally).validateFileLocally(invalidFile, task); }).toThrow(
        'Invalid filename "WITH_MAJ_HOOK"',
      )

      expect(task.output).toContain('Invalid filename "WITH_MAJ_HOOK"')
      expect((cmd as unknown as PushWithValidateFileLocally).failedCount).toBe(1)
    })

    it('accepts a nested filename', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const nestedFile: HookFile = {
        content: '<?php\n\ndeclare(strict_types=1);\n\nfinal class ContentFilters {}\n',
        filename: 'content/filters',
      }

      expect(() => { (cmd as unknown as PushWithValidateFileLocally).validateFileLocally(nestedFile); }).not.toThrow()
    })

    it('rejects a filename attempting path traversal', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const traversalFile: HookFile = {content: '<?php', filename: 'content/..'}

      expect(() => { (cmd as unknown as PushWithValidateFileLocally).validateFileLocally(traversalFile); }).toThrow(
        'Invalid filename "content/.."',
      )
    })

    it('rejects a file missing declare(strict_types=1);', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const missingDeclare: HookFile = {content: '<?php\nfinal class Hello {}\n', filename: 'hello'}

      expect(() => { (cmd as unknown as PushWithValidateFileLocally).validateFileLocally(missingDeclare); }).toThrow(
        'declare(strict_types=1);" is missing',
      )
      expect((cmd as unknown as PushWithValidateFileLocally).failedCount).toBe(1)
    })

    it('rejects a file with declare(strict_types=1); appearing more than once', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const duplicateDeclare: HookFile = {
        content: '<?php\ndeclare(strict_types=1);\ndeclare(strict_types=1);\nfinal class Hello {}\n',
        filename: 'hello',
      }

      expect(() => { (cmd as unknown as PushWithValidateFileLocally).validateFileLocally(duplicateDeclare); }).toThrow(
        'declare(strict_types=1);" appears more than once',
      )
      expect((cmd as unknown as PushWithValidateFileLocally).failedCount).toBe(1)
    })
  })

  describe('pushBatch', () => {
    // The full expectedRevision/public/syntax_check-skipped/412-failure matrix lives once in
    // api/push.test.ts: pushBatch() here is the exact same shared resourcePushCommand() factory
    // code, not a reimplementation. This is a smoke test that hook wires into the same shared
    // code with its own endpoint; the end-to-end run() test below covers the rest.
    it('POSTs to loopress/v1/hook-files/batch with the filename and raw content in the body', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const internals = cmd as unknown as PushWithPushBatch
      internals.siteConfig = makeEnv('production', 'https://acme.com')
      const post = vi.fn<(...args: unknown[]) => Promise<BatchPushResult>>().mockResolvedValue({files: [{filename: 'hello'}], pruned: []})
      internals.wpClient = {post}
      const file: HookFile = {content: '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n', filename: 'hello'}

      await internals.pushBatch([file], [], undefined)

      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', {
        files: [{content: file.content, filename: file.filename}],
        prune: [],
      })
    })
  })

  describe('run', () => {
    class TestPush extends Push {
      // No `override`/direct field access: the factory's instance type (CommandClass) hides
      // protected members, they only exist at runtime.
      protected async guardProductionPush(): Promise<void> {}
      protected async recordDeployment(): Promise<void> {}

      setup(localConfig: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
        Object.assign(this, {dryRun: false, localConfig, siteConfig})
      }
    }

    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'lps-hook-push-run-test-'))
    })

    afterEach(() => {
      rmSync(dir, {force: true, recursive: true})
    })

    function make(argv: string[] = [], overwrite = false) {
      const cmd = new TestPush(argv, fakeOclifConfig)
      cmd.setup({rootDir: dir}, makeEnv('production', 'https://acme.com'))
      Object.assign(cmd, {overwrite})
      const logs = silenceLogs(cmd)
      const post = vi.fn<(...args: unknown[]) => Promise<BatchPushResult>>().mockResolvedValue({files: [{filename: 'hello'}], pruned: []})
      const get = vi.fn().mockResolvedValue([])
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {get, post}
      return {cmd, get, logs, post}
    }

    it('pushes every local file in one atomic batch request, logs the banner and found count, and reports success', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, logs, post} = make([dir])

      const result = await cmd.run()

      expect(logs.log).toHaveBeenCalledWith('Pushing hooks to https://acme.com')
      expect(logs.log).toHaveBeenCalledWith('Found 1 hook file to push')
      expect(post).toHaveBeenCalledWith(
        'loopress/v1/hook-files/batch',
        expect.objectContaining({files: [expect.objectContaining({filename: 'hello'})]}),
      )
      expect(logs.log).toHaveBeenCalledWith('All hooks pushed.')
      expect(result).toEqual({pruned: [], pushed: ['hello'], status: 'success'})
    })

    it('stops before any write when a file is not UTF-8, so its copy on the site is not pruned', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      writeFileSync(join(dir, 'latin1.php'), Buffer.from('<?php // caf\u{E9}\n', 'latin1'))
      const {cmd, get, post} = make([dir])
      get.mockResolvedValue([{content: '<?php', filename: 'latin1'}])
      // Not production: the prune needs no confirmation.
      cmd.setup({rootDir: dir}, makeEnv('local', 'https://acme.test'))
      Object.assign(cmd, {overwrite: true})

      await expect(cmd.run()).rejects.toThrow()

      expect(post).not.toHaveBeenCalled()
    })

    it('prints what the site warns about a file, and returns it', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, logs, post} = make([dir])
      const warning = "hooks/hello.php: caps() is on the security hook 'user_has_cap': if it throws, its restriction is skipped. Add onError: 'throw'."
      post.mockResolvedValue({files: [{filename: 'hello', warnings: [warning]}], pruned: []})

      const result = await cmd.run()

      expect(logs.warn).toHaveBeenCalledWith(warning)
      expect(result.warnings).toEqual([warning])
    })

    it('warns on a dry run about a security hook without onError: throw, and not with it', async () => {
      const hook = (attribute: string) =>
        `<?php\n\ndeclare(strict_types=1);\n\nuse Loopress\\Hooks\\Attribute\\Filter;\n\nfinal class Hello {\n    ${attribute}\n    public function caps(array $caps): array { return $caps; }\n}\n`
      writeFileSync(join(dir, 'hello.php'), hook("#[Filter('user_has_cap')]"))
      writeFileSync(join(dir, 'strict.php'), hook("#[Filter('user_has_cap', onError: 'throw')]"))
      const {cmd, logs, post} = make([dir])
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true

      const result = await cmd.run()

      expect(post).not.toHaveBeenCalled()
      expect(result.warnings).toEqual(["hooks/hello.php: caps() is on the security hook 'user_has_cap': if it throws, its restriction is skipped. Add onError: 'throw'."])
      expect(logs.warn).toHaveBeenCalledTimes(1)
    })

    it('warns on a push and on a dry run about a hook that imports no Loopress attribute', async () => {
      writeFileSync(join(dir, 'hello.php'), "<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {\n    #[Action('init')]\n    public function run(): void {}\n}\n")
      const idle = expect.stringContaining('hooks/hello.php: #[Action] is not imported')

      const push = make([dir])
      expect((await push.cmd.run()).warnings).toEqual([idle])
      expect(push.logs.warn).toHaveBeenCalledWith(idle)

      const dry = make([dir])
      ;(dry.cmd as unknown as {dryRun: boolean}).dryRun = true
      expect((await dry.cmd.run()).warnings).toEqual([idle])
    })

    it('pushes a file the parser cannot read, with a warning', async () => {
      // Valid PHP, a `#` comment inside an attribute.
      writeFileSync(join(dir, 'hello.php'), "<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {\n    #[Other('a'), # why\n    More]\n    public function run(): void {}\n}\n")
      const {cmd, post} = make([dir])

      expect((await cmd.run()).warnings).toEqual([expect.stringContaining('hello.php could not be checked locally')])
      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', expect.objectContaining({files: [expect.objectContaining({filename: 'hello'})]}))
    })

    it('still warns about an idle hook file the site already holds', async () => {
      const content = "<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {\n    #[Action('init')]\n    public function run(): void {}\n}\n"
      writeFileSync(join(dir, 'hello.php'), content)
      const {cmd, get, post} = make([dir])
      get.mockResolvedValue([{content, filename: 'hello'}])

      expect((await cmd.run()).warnings).toEqual([expect.stringContaining('#[Action] is not imported')])
      expect(post).not.toHaveBeenCalled()
    })

    it('sends expectedRevision end to end, computed from the remote listing read for the rollback snapshot (#234)', async () => {
      const remoteContent = '<?php\n\ndeclare(strict_types=1);\n\nfinal class OldHello {}\n'
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, get, post} = make([dir])
      get.mockResolvedValue([{content: remoteContent, filename: 'hello'}])

      await cmd.run()

      const expectedFile = expect.objectContaining({expectedRevision: sha256(remoteContent), filename: 'hello'})
      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', expect.objectContaining({files: [expectedFile]}))
    })

    it('leaves out of the batch the files the site already holds as they are', async () => {
      const same = '<?php\n\ndeclare(strict_types=1);\n\nfinal class Same {}\n'
      writeFileSync(join(dir, 'same.php'), same)
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, get, logs, post} = make([dir])
      get.mockResolvedValue([{content: same, filename: 'same'}, {content: '<?php\n\ndeclare(strict_types=1);\n\nfinal class Old {}\n', filename: 'hello'}])

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', expect.objectContaining({files: [expect.objectContaining({filename: 'hello'})]}))
      expect(logs.log).toHaveBeenCalledWith('hooks: 1 unchanged')
      expect(logs.log).toHaveBeenCalledWith('All hooks pushed.')
    })

    it('keeps an omitted file out of the snapshot, so a remote edit to it during the push is drift for rollback', async () => {
      const php = (name: string) => `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${name} {}\n`
      writeFileSync(join(dir, 'a.php'), php('A'))
      writeFileSync(join(dir, 'b.php'), php('B2'))
      const {cmd, get} = make([dir])
      const editedA = php('EditedA')
      get
        .mockResolvedValueOnce([{content: php('A'), filename: 'a'}, {content: php('B1'), filename: 'b'}])
        .mockResolvedValueOnce([])
        .mockResolvedValue([{content: editedA, filename: 'a'}, {content: php('B2'), filename: 'b'}])

      await cmd.run()

      const snapshot = await readSnapshot(dir, 'hook', 'production')
      expect(snapshot.afterState.a).toBe(php('A'))
      expect(snapshot.afterState.b).toBe(php('B2'))
      const current = new Map<string, unknown>([['a', editedA], ['b', php('B2')]])
      expect(compareStates(recordToState(snapshot.afterState), current, {left: 'snapshot', right: 'site'}).changed.map((change) => change.id)).toEqual(['a'])
    })

    it('keeps a file added on the site during the push out of the snapshot, so rollback does not delete it unseen', async () => {
      const php = (name: string) => `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${name} {}\n`
      writeFileSync(join(dir, 'a.php'), php('A2'))
      const {cmd, get} = make([dir, '--no-prune'])
      get
        .mockResolvedValueOnce([{content: php('A1'), filename: 'a'}, {content: php('Kept'), filename: 'kept'}])
        .mockResolvedValue([{content: php('A2'), filename: 'a'}, {content: php('KeptEdited'), filename: 'kept'}, {content: php('Teammate'), filename: 'teammate'}])

      await cmd.run()

      const snapshot = await readSnapshot(dir, 'hook', 'production')
      expect(snapshot.afterState).toEqual({a: php('A2'), kept: php('Kept')})
      // The next push compares with this: the teammate's file must read as added since.
      expect((await readLastSeen(dir, 'hook', 'production'))?.state).toEqual(recordToState(snapshot.afterState))
    })

    it('records a pruned file as gone in the snapshot', async () => {
      const php = (name: string) => `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${name} {}\n`
      writeFileSync(join(dir, 'a.php'), php('A'))
      const {cmd, get, post} = make([dir])
      Object.assign(cmd, {yes: true})
      post.mockResolvedValue({files: [], pruned: ['stale']})
      get
        .mockResolvedValueOnce([{content: php('A'), filename: 'a'}, {content: php('Stale'), filename: 'stale'}])
        .mockResolvedValue([{content: php('A'), filename: 'a'}])

      await cmd.run()

      const snapshot = await readSnapshot(dir, 'hook', 'production')
      expect(snapshot.beforeState).toEqual({a: php('A'), stale: php('Stale')})
      expect(snapshot.afterState).toEqual({a: php('A')})
    })

    it('sends no request when every file is already on the site', async () => {
      const same = '<?php\n\ndeclare(strict_types=1);\n\nfinal class Same {}\n'
      writeFileSync(join(dir, 'same.php'), same)
      const {cmd, get, logs, post} = make([dir])
      get.mockResolvedValue([{content: same, filename: 'same'}])

      const result = await cmd.run()

      expect(post).not.toHaveBeenCalled()
      expect(logs.log).toHaveBeenCalledWith('All hooks already up to date.')
      expect(result).toEqual({pruned: [], pushed: [], status: 'success'})
    })

    it('sends a file edited after the site was compared, planning from the content it sends', async () => {
      const php = (name: string) => `<?php\n\ndeclare(strict_types=1);\n\nfinal class ${name} {}\n`
      writeFileSync(join(dir, 'a.php'), php('A1'))
      const {cmd, get, post} = make([dir])
      get.mockResolvedValue([{content: php('A1'), filename: 'a'}])
      const compare = Object.getPrototypeOf(Object.getPrototypeOf(cmd)) as {compareBeforePush: (...args: unknown[]) => Promise<void>}
      const original = compare.compareBeforePush
      vi.spyOn(cmd as unknown as typeof compare, 'compareBeforePush').mockImplementation(async function (this: unknown, ...args: unknown[]) {
        await original.apply(this, args)
        writeFileSync(join(dir, 'a.php'), php('A2'))
      })
      post.mockResolvedValue({files: [{filename: 'a'}], pruned: []})

      await cmd.run()

      const sent = expect.objectContaining({content: php('A2'), filename: 'a'})
      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', expect.objectContaining({files: [sent]}))
    })

    it('stops before any write when the remote state cannot be read', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, get, post} = make([dir])
      get.mockRejectedValue(new Error('site unreachable'))

      await expect(cmd.run()).rejects.toThrow(/--overwrite to skip the check/u)

      expect(post).not.toHaveBeenCalled()
    })

    it('pushes with --overwrite and warns that no rollback snapshot was saved when the remote state cannot be read', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, get, logs, post} = make([dir], true)
      get.mockRejectedValueOnce(new Error('site unreachable'))

      await cmd.run()

      expect(post).toHaveBeenCalled()
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('no rollback snapshot was saved'))
    })

    it('errors with the failed count, before ever calling the API, when a local file fails validation', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\nfinal class Hello {}\n') // missing declare(strict_types=1);
      const {cmd, post} = make([dir])

      await expect(cmd.run()).rejects.toThrow(/1 hook file.*failed to push/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('errors, nothing changed, when the site refuses the batch (4xx)', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, post} = make([dir])
      post.mockRejectedValue(new Error('boom', {cause: {response: {statusCode: 400}}}))

      await expect(cmd.run()).rejects.toThrow('Push failed, nothing was changed on https://acme.com: boom')
    })

    it('does not claim nothing changed when the batch fails without a refusal (a 500, a cut connection)', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, post} = make([dir])
      post.mockRejectedValue(new Error('boom', {cause: {response: {statusCode: 500}}}))

      await expect(cmd.run()).rejects.toThrow(
        'Push failed on https://acme.com, and the site may have applied it before failing (check with `lps hook diff`): boom',
      )
    })

    it('saves no snapshot and reports no partial push when the site refuses the batch', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, get, logs, post} = make([dir])
      get.mockResolvedValue([])
      post.mockRejectedValue(new Error('boom', {cause: {response: {statusCode: 409}}}))

      await expect(cmd.run()).rejects.toThrow('Push failed, nothing was changed on https://acme.com: boom')

      // Read before the push only: no after-push read for a snapshot.
      expect(get.mock.calls.map(([path]) => String(path))).toEqual(['loopress/v1/hook-files', 'loopress/v1/snapshots?resource=hook'])
      expect(logs.warn).not.toHaveBeenCalledWith(expect.stringContaining('stopped partway'))
    })

    it('does not push anything on a dry run, and reports dry-run status', async () => {
      writeFileSync(join(dir, 'hello.php'), '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n')
      const {cmd, post} = make([dir])
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true

      const result = await cmd.run()

      expect(post).not.toHaveBeenCalled()
      expect(result.status).toBe('dry-run')
    })

    it('marks each file of a dry run created, changed or unchanged against the site', async () => {
      const content = '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n'
      writeFileSync(join(dir, 'hello.php'), content)
      writeFileSync(join(dir, 'info.php'), content.replace('Hello', 'Info'))
      writeFileSync(join(dir, 'new.php'), content.replace('Hello', 'Fresh'))
      const {cmd, get, logs} = make([dir])
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      get.mockResolvedValue([
        {content, filename: 'hello'},
        {content: 'old', filename: 'info'},
        {content: 'site only', filename: 'other'},
      ])

      const result = await cmd.run()

      // `pushed` keeps listing every local file, for consumers that read it.
      expect(result).toEqual({
        changes: [
          {id: 'hello', status: 'unchanged'},
          {id: 'info', site: expect.any(String), status: 'changed'},
          {id: 'new', status: 'created'},
        ],
        pruned: ['other'],
        pushed: ['hello', 'info', 'new'],
        status: 'dry-run',
      })
      expect(logs.log).toHaveBeenCalledWith('[dry-run] unchanged: hello')
    })

    const validHook = '<?php\n\ndeclare(strict_types=1);\n\nfinal class Hello {}\n'

    it('prunes server-side files not present locally by default, in the same atomic batch', async () => {
      writeFileSync(join(dir, 'hello.php'), validHook)
      const {cmd, get, logs, post} = make([dir])
      ;(cmd as unknown as {yes: boolean}).yes = true
      get.mockResolvedValue([{filename: 'stale'}])
      post.mockResolvedValue({files: [{filename: 'hello'}], pruned: ['stale']})

      const result = await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', expect.objectContaining({prune: ['stale']}))
      expect(result.pruned).toEqual(['stale'])
      expect(logs.log).toHaveBeenCalledWith('Pruned: stale')
    })

    // `stale` is on the site when the outside-edit check reads it, `late` lands right after.
    it('does not prune a file added on the site after the outside-edit check read it', async () => {
      writeFileSync(join(dir, 'hello.php'), validHook)
      const {cmd, get, post} = make([dir])
      ;(cmd as unknown as {yes: boolean}).yes = true
      get.mockResolvedValue([{filename: 'late'}, {filename: 'stale'}]).mockResolvedValueOnce([{filename: 'stale'}])
      post.mockResolvedValue({files: [{filename: 'hello'}], pruned: ['stale']})

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', expect.objectContaining({prune: ['stale']}))
    })

    function makeTyped(name: string, type: string) {
      writeFileSync(join(dir, 'hello.php'), validHook)
      const made = make([dir])
      ;(made.cmd as unknown as {siteConfig: unknown}).siteConfig = {...makeEnv(name, 'https://acme.com'), type}
      made.get.mockResolvedValue([{filename: 'stale'}])
      made.post.mockResolvedValue({files: [{filename: 'hello'}], pruned: ['stale']})
      return made.cmd
    }

    it('asks to confirm a prune by type: an environment typed production needs it whatever its name', async () => {
      await expect(makeTyped('live', 'production').run()).rejects.toThrow(/would prune .* stdin is not a TTY/u)
    })

    it('does not ask for a prune on an environment named production but typed staging', async () => {
      await expect(makeTyped('production', 'staging').run()).resolves.toBeDefined()
    })

    it('keeps server-side files with --no-prune', async () => {
      writeFileSync(join(dir, 'hello.php'), validHook)
      const {cmd, get, post} = make([dir, '--no-prune'])
      get.mockResolvedValue([{filename: 'stale'}])

      await cmd.run()

      expect(post).toHaveBeenCalledWith('loopress/v1/hook-files/batch', expect.objectContaining({prune: []}))
    })

    it('refuses to prune, naming the path, when the local directory holds no PHP file', async () => {
      const {cmd, get, post} = make([dir])
      get.mockResolvedValue([{filename: 'stale'}])

      await expect(cmd.run()).rejects.toThrow(`Refusing to prune: ${dir}`)
      expect(post).not.toHaveBeenCalled()
    })

    it('names a way out that exists, in the refusal', async () => {
      const {cmd, get} = make([dir])
      get.mockResolvedValue([{filename: 'stale'}])

      await expect(cmd.run()).rejects.toThrow(/lps hook rm.*--no-prune.*--skip hook/u)
    })

    it('is a no-op, not a refusal, when the directory is empty and so is the site', async () => {
      const {cmd, get, post} = make([dir])
      get.mockResolvedValue([])

      expect(await cmd.run()).toEqual({pruned: [], pushed: [], status: 'success'})
      expect(post).not.toHaveBeenCalled()
    })

    it('refuses to prune when the local directory is missing', async () => {
      const {cmd, get, post} = make([join(dir, 'missing')])
      get.mockResolvedValue([{filename: 'stale'}])

      await expect(cmd.run()).rejects.toThrow(/Refusing to prune: .*missing is missing or holds no PHP file/u)
      expect(post).not.toHaveBeenCalled()
    })

    it('does not refuse an empty directory with --no-prune', async () => {
      const {cmd, get, post} = make([dir, '--no-prune'])

      expect(await cmd.run()).toEqual({pruned: [], pushed: [], status: 'success'})
      expect(post).not.toHaveBeenCalled()
      expect(get).toHaveBeenCalledTimes(2) // no after-push snapshot read (it made 3)
    })
  })
})
