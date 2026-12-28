import type * as FsPromises from 'node:fs/promises'

import {confirm} from '@inquirer/prompts'
import {existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {rename} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {activateExclusions} from '../../../src/adapters/files/exclude.js'
import {type LoopressLocalConfig} from '../../../src/adapters/files/loopress-config.js'
import {isInteractive} from '../../../src/adapters/prompts/interactive.js'
import {writeSnapshot} from '../../../src/adapters/state/snapshot-store.js'
import {CAPABILITIES_ENDPOINT} from '../../../src/adapters/wordpress/capabilities.js'
import Push from '../../../src/commands/snippet/push.js'
import {buildMetaFile, normalizeSnippet, SNIPPETS_ENDPOINT} from '../../../src/resources/snippet/format.js'
import {type Snippet} from '../../../src/resources/snippet/types.js'
import {type EnvironmentConfig} from '../../../src/types/config.js'
import {makeCapabilities} from '../../helpers/capabilities.js'
import {notFoundError} from '../../helpers/http-error.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'
import {readJson} from '../../helpers/read-json.js'

vi.mock('@inquirer/prompts', () => ({confirm: vi.fn()}))
vi.mock('../../../src/adapters/prompts/interactive.js', () => ({isInteractive: vi.fn(() => false)}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {...actual, rename: vi.fn(actual.rename)}
})

// loadSnippets() and ensureCanonicalFilename() are private; the cast below is the
// same escape hatch used throughout this suite to unit-test command internals
// without going through the full oclif run() lifecycle.
type PushWithLoadSnippets = {loadSnippets(path: string): Promise<Snippet[]>}
type PushWithEnsureCanonicalFilename = {ensureCanonicalFilename(snippet: Snippet, id: number, name: string): Promise<void>}
type PushWithPushSnippet = {
  dryRun: boolean
  failedCount: number
  planRefusals(snippets: Snippet[], id: (snippet: Snippet) => string): Promise<Array<{flag: string; id: string; reason: string}>>
  pushSnippet(snippet: Snippet, task?: {output: string}): Promise<number | undefined>
  wpClient: {get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>}
}

const LOADED: Snippet = {
  active: false,
  code: '',
  insertMethod: 'auto',
  location: 'everywhere',
  name: 'demo',
  path: '',
  priority: 10,
  shortcodeAttributes: [],
  tags: [],
  type: 'php',
}

// Mirrors WpClient.isNotFoundError()'s expected shape (see adapters/wordpress/wp-client.ts).
function byName(a: string, b: string): number {
  return a.localeCompare(b)
}

describe('snippet push', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-push-test-'))
    vi.mocked(rename).mockClear()
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  describe('loadSnippets type resolution', () => {
    it('uses the type recorded in the sidecar .json meta file', async () => {
      writeFileSync(join(dir, '1-hello.txt'), 'Just a message')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, name: 'Hello', type: 'text'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets).toHaveLength(1)
        expect(snippets[0]?.type).toBe('text')
      })
    })

    it('falls back to the file extension when the meta file has no type', async () => {
      writeFileSync(join(dir, '1-hello.txt'), 'Just a message')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, name: 'Hello'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.type).toBe('text')
      })
    })

    it('falls back to the file extension when there is no meta file at all', async () => {
      writeFileSync(join(dir, '2-legacy.php'), '<?php echo 1;')

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.type).toBe('php')
      })
    })

    it('refuses a snippet whose meta type is invalid', async () => {
      writeFileSync(join(dir, '3-css.css'), 'body { margin: 0; }')
      writeFileSync(join(dir, '3-css.json'), JSON.stringify({id: 3, name: 'Style', type: 'not-a-real-type'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets).toEqual([])
      })
    })

    it('never relabels a non-php snippet as php just because it lacks meta', async () => {
      writeFileSync(join(dir, '4-note.txt'), 'Thank you for reading!')

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.type).toBe('text')
      })
    })
  })

  describe('loadSnippets active resolution', () => {
    it('uses the active flag recorded in the sidecar .json meta file', async () => {
      writeFileSync(join(dir, '1-hello.txt'), 'Just a message')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({active: true, id: 1, name: 'Hello'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.active).toBe(true)
      })
    })

    it('defaults to inactive when the meta file has no active flag', async () => {
      writeFileSync(join(dir, '1-hello.txt'), 'Just a message')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, name: 'Hello'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.active).toBe(false)
      })
    })

    it('defaults to inactive when there is no meta file at all', async () => {
      writeFileSync(join(dir, '2-legacy.php'), '<?php echo 1;')

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.active).toBe(false)
      })
    })
  })

  describe('loadSnippets tags resolution', () => {
    it('uses the tags recorded in the sidecar .json meta file', async () => {
      writeFileSync(join(dir, '1-hello.txt'), 'Just a message')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, name: 'Hello', tags: ['foo', 'bar']}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.tags).toEqual(['foo', 'bar'])
      })
    })

    it('defaults to no tags when the meta file has no tags', async () => {
      writeFileSync(join(dir, '1-hello.txt'), 'Just a message')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, name: 'Hello'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.tags).toEqual([])
      })
    })

    it('defaults to no tags when there is no meta file at all', async () => {
      writeFileSync(join(dir, '2-legacy.php'), '<?php echo 1;')

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.tags).toEqual([])
      })
    })
  })

  describe('loadSnippets location resolution', () => {
    it('uses the location recorded in the sidecar .json meta file', async () => {
      writeFileSync(join(dir, '1-hello.php'), '<?php echo 1;')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, location: 'frontend', name: 'Hello'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.location).toBe('frontend')
      })
    })

    it('defaults to a type-appropriate location when the meta file has no location', async () => {
      writeFileSync(join(dir, '1-hello.php'), '<?php echo 1;')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, name: 'Hello'}))
      writeFileSync(join(dir, '2-style.css'), 'body { margin: 0; }')
      writeFileSync(join(dir, '2-style.json'), JSON.stringify({id: 2, name: 'Style'}))

      return loadSnippets(dir).then((snippets) => {
        const byType: Record<string, string> = {}
        for (const snippet of snippets) byType[snippet.type] = snippet.location

        expect(byType.php).toBe('everywhere')
        expect(byType.css).toBe('header')
      })
    })

    it('refuses a snippet whose location is invalid', async () => {
      writeFileSync(join(dir, '1-hello.php'), '<?php echo 1;')
      writeFileSync(join(dir, '1-hello.json'), JSON.stringify({id: 1, location: 'not-a-real-location', name: 'Hello'}))

      return loadSnippets(dir).then((snippets) => {
        expect(snippets).toEqual([])
      })
    })
  })

  describe('loadSnippets insertMethod/priority/shortcodeAttributes resolution', () => {
    it('uses the insertMethod, priority and shortcodeAttributes recorded in the sidecar', async () => {
      writeFileSync(join(dir, '1-hello.php'), '<?php echo 1;')
      writeFileSync(
        join(dir, '1-hello.json'),
        JSON.stringify({id: 1, insertMethod: 'shortcode', name: 'Hello', priority: 25, shortcodeAttributes: ['color']}),
      )

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.insertMethod).toBe('shortcode')
        expect(snippets[0]?.priority).toBe(25)
        expect(snippets[0]?.shortcodeAttributes).toEqual(['color'])
      })
    })

    it('defaults insertMethod to "auto", priority to 10 and shortcodeAttributes to an empty array', async () => {
      writeFileSync(join(dir, '2-legacy.php'), '<?php echo 1;')

      return loadSnippets(dir).then((snippets) => {
        expect(snippets[0]?.insertMethod).toBe('auto')
        expect(snippets[0]?.priority).toBe(10)
        expect(snippets[0]?.shortcodeAttributes).toEqual([])
      })
    })
  })

  describe('loadSnippets error isolation', () => {
    it('skips a snippet with a malformed sidecar .json instead of aborting the whole push', async () => {
      writeFileSync(join(dir, '1-broken.php'), '<?php echo 1;')
      writeFileSync(join(dir, '1-broken.json'), '{ this is not valid json !!')
      writeFileSync(join(dir, '2-fine.php'), '<?php echo 2;')
      writeFileSync(join(dir, '2-fine.json'), JSON.stringify({id: 2, name: 'Fine'}))

      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)

      ;(cmd as unknown as PushWithPushSnippet).wpClient = {get: vi.fn(), post: vi.fn(), put: vi.fn()}

      const snippets = await (cmd as unknown as PushWithLoadSnippets).loadSnippets(dir)

      expect(snippets).toHaveLength(1)
      expect(snippets[0]?.name).toBe('Fine')
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('1-broken.json'))
    })
  })

  describe('ensureCanonicalFilename', () => {
    it('renames a file with no id/slug in its name (e.g. a hand-created demo.php)', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php\n\necho "salut";')
      writeFileSync(join(dir, 'demo.json'), JSON.stringify({id: 8}))

      await ensureCanonicalFilename(
        {
          active: false,
          code: '<?php\n\necho "salut";',
          id: 8,
          insertMethod: 'auto',
          location: 'everywhere',
          name: 'demo',
          path: join(dir, 'demo.php'),
          priority: 10,
          shortcodeAttributes: [],
          tags: [],
          type: 'php',
        },
        8,
        'demo',
      )

      const files = readdirSync(dir).toSorted((a, b) => a.localeCompare(b))
      expect(files).toEqual(['8-demo.json', '8-demo.php'])
      expect(existsSync(join(dir, 'demo.php'))).toBe(false)
      expect(existsSync(join(dir, 'demo.json'))).toBe(false)
      expect(readJson(dir, '8-demo.json')).toEqual({active: false, id: 8, location: 'everywhere', name: 'demo', type: 'php'})
    })

    it('writes the sidecar a pull would, keys and order, and keeps $schema', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php echo 1;')
      writeFileSync(join(dir, 'demo.json'), JSON.stringify({$schema: './s.json', active: true, description: '', name: 'demo', priority: 5, tags: ['a']}))
      const site = {active: true, code: 'echo 1;', id: 8, location: 'everywhere', name: 'demo', priority: 5, tags: ['a'], type: 'php'}

      await ensureCanonicalFilename({active: true, description: '', path: join(dir, 'demo.php'), priority: 5, tags: ['a']}, 8, 'demo')

      expect(readFileSync(join(dir, '8-demo.json'), 'utf8')).toBe(buildMetaFile(normalizeSnippet(site), {$schema: './s.json'}))
      expect(Object.keys(readJson(dir, '8-demo.json') as Record<string, unknown>)).toEqual(['$schema', 'id', 'name', 'type', 'active', 'location', 'tags', 'priority'])
    })

    it('renames a file with no sidecar at all', async () => {
      writeFileSync(join(dir, 'foo.php'), '<?php echo 1;')

      await ensureCanonicalFilename({code: '<?php echo 1;', path: join(dir, 'foo.php'), type: 'php'}, 5, 'foo')

      expect(readdirSync(dir).toSorted(byName)).toEqual(['5-foo.json', '5-foo.php'])
    })

    it('leaves an already-canonical file in place', async () => {
      writeFileSync(join(dir, '6-hello.txt'), 'hi')
      writeFileSync(join(dir, '6-hello.json'), JSON.stringify({id: 6, name: 'hello', type: 'text'}))

      await ensureCanonicalFilename(
        {
          active: false,
          code: 'hi',
          id: 6,
          insertMethod: 'auto',
          location: 'footer',
          name: 'hello',
          path: join(dir, '6-hello.txt'),
          priority: 10,
          shortcodeAttributes: [],
          tags: [],
          type: 'text',
        },
        6,
        'hello',
      )

      expect(readdirSync(dir).toSorted(byName)).toEqual(['6-hello.json', '6-hello.txt'])
    })

    it('slugifies a name with spaces and punctuation for the new filename', async () => {
      writeFileSync(join(dir, 'weird name.php'), '<?php echo 1;')

      await ensureCanonicalFilename(
        {code: '<?php echo 1;', path: join(dir, 'weird name.php'), type: 'php'},
        9,
        'Weird Name!',
      )

      expect(readdirSync(dir).toSorted(byName)).toEqual(['9-weird-name.json', '9-weird-name.php'])
    })

    it('persists the id under the current filename before attempting the rename, so a failed rename does not lose it', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php echo 1;')

      // The first rename is the sidecar's own atomic write, the second the source file's.
      const {rename: realRename} = await vi.importActual<typeof FsPromises>('node:fs/promises')
      vi.mocked(rename).mockImplementationOnce(realRename).mockRejectedValueOnce(new Error('EPERM'))

      await expect(ensureCanonicalFilename({code: '<?php echo 1;', path: join(dir, 'demo.php'), type: 'php'}, 8, 'demo')).rejects.toThrow(
        'EPERM',
      )

      // The source file was never renamed (rename failed), but its sidecar already carries
      // the id: a retry of `snippet push` will read demo.php + demo.json and see the id,
      // so it PUTs an update instead of POSTing a duplicate create.
      expect(existsSync(join(dir, 'demo.php'))).toBe(true)
      expect(readJson(dir, 'demo.json')).toEqual({active: false, id: 8, location: 'everywhere', name: 'demo', type: 'php'})
    })
  })

  describe('pushSnippet', () => {
    const snippet: Snippet = {
      active: false,
      code: '<?php echo 1;',
      id: 8,
      insertMethod: 'auto',
      location: 'everywhere',
      name: 'demo',
      path: join('/tmp', 'demo.php'),
      priority: 10,
      shortcodeAttributes: [],
      tags: [],
      type: 'php',
    }

    it('routes the failure message through task.output instead of warn, and rethrows so Listr marks the task failed', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockRejectedValueOnce(new Error('boom'))
      ;(cmd as unknown as PushWithPushSnippet).wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await expect((cmd as unknown as PushWithPushSnippet).pushSnippet(snippet, task)).rejects.toThrow('boom')

      expect(task.output).toBe('Failed to push demo: boom')
      expect(logs.warn).not.toHaveBeenCalled()
      expect((cmd as unknown as PushWithPushSnippet).failedCount).toBe(1)
    })

    it('falls back to warn when called without a task (e.g. directly in tests)', async () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockRejectedValueOnce(new Error('boom'))
      ;(cmd as unknown as PushWithPushSnippet).wpClient = {get, post: vi.fn(), put}

      await expect((cmd as unknown as PushWithPushSnippet).pushSnippet(snippet)).rejects.toThrow('boom')

      expect(logs.warn).toHaveBeenCalledWith('  Failed to push demo: boom')
      expect((cmd as unknown as PushWithPushSnippet).failedCount).toBe(1)
    })

    it('returns the id assigned by the site when creating a new snippet, for callers (e.g. --json) that need it', async () => {
      writeFileSync(join(dir, '42-demo.php'), '<?php echo 1;')
      const newSnippet: Snippet = {...snippet, id: undefined, path: join(dir, '42-demo.php')}

      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn()
      const post = vi.fn().mockResolvedValueOnce({id: 42, name: 'demo'})
      const put = vi.fn()
      ;(cmd as unknown as PushWithPushSnippet).wpClient = {get, post, put}

      const id = await (cmd as unknown as PushWithPushSnippet).pushSnippet(newSnippet)

      expect(id).toBe(42)
      expect(put).not.toHaveBeenCalled()
      // No known remote id to read a revision for; a first push must never attempt the GET.
      expect(get).not.toHaveBeenCalled()
    })

    it('keeps an HTML snippet\'s inline <?php tag and the sidecar description, so a pull then push changes nothing', async () => {
      writeFileSync(join(dir, '4-current-year.html'), "<?php echo date( 'Y' ); ?>")
      const htmlSnippet: Snippet = {
        ...snippet,
        code: "<?php echo date( 'Y' ); ?>",
        description: 'Shortcode for inserting the current year.',
        id: 4,
        path: join(dir, '4-current-year.html'),
        type: 'html',
      }

      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockResolvedValueOnce({})
      ;(cmd as unknown as PushWithPushSnippet).wpClient = {get, post: vi.fn(), put}

      await (cmd as unknown as PushWithPushSnippet).pushSnippet(htmlSnippet)

      expect(put).toHaveBeenCalledWith(
        `${SNIPPETS_ENDPOINT}/4`,
        expect.objectContaining({code: "<?php echo date( 'Y' ); ?>", description: 'Shortcode for inserting the current year.'}),
      )
    })

    it('skips every file sharing an id with another one instead of letting the last write win', () => {
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const a = {...snippet, id: 9, path: join(dir, '9-disable-admin-bar.php')}
      const b = {...snippet, id: 9, path: join(dir, '9-qa-css.css')}
      const c = {...snippet, id: 10, path: join(dir, '10-other.php')}
      const d = {...snippet, id: 9, path: join(dir, '9-third.js')}

      const {duplicates, snippets: kept} = (cmd as unknown as {withoutDuplicateIds(s: Snippet[]): {duplicates: string[]; snippets: Snippet[]}}).withoutDuplicateIds([a, b, c, d])

      expect(kept).toEqual([c])
      // Refused in the apply (refuseInApply), each counted as failed there.
      expect(duplicates).toEqual([a.path, b.path, d.path])
      expect(logs.warn.mock.calls).toEqual([
        [`Skipping "${a.path}": id 9 is also used by ${b.path}, ${d.path}.`],
        [`Skipping "${b.path}": id 9 is also used by ${a.path}, ${d.path}.`],
        [`Skipping "${d.path}": id 9 is also used by ${a.path}, ${b.path}.`],
      ])
    })

    it('returns the existing id when updating an already-linked snippet', async () => {
      writeFileSync(join(dir, '8-demo.php'), '<?php echo 1;')
      const existingSnippet = {...snippet, path: join(dir, '8-demo.php')}

      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockResolvedValueOnce({revision: 'rev-1'})
      const put = vi.fn().mockResolvedValueOnce({})
      ;(cmd as unknown as PushWithPushSnippet).wpClient = {get, post: vi.fn(), put}

      const id = await (cmd as unknown as PushWithPushSnippet).pushSnippet(existingSnippet)

      expect(id).toBe(8)
      expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/8`, expect.any(Object))
    })
  })

  describe('pushSnippet: conditional write (#234)', () => {
    const snippet: Snippet = {
      active: false,
      code: '<?php echo 1;',
      id: 8,
      insertMethod: 'auto',
      location: 'everywhere',
      name: 'demo',
      path: join('/tmp', 'demo.php'),
      priority: 10,
      shortcodeAttributes: [],
      tags: [],
      type: 'php',
    }

    function makeCmd(): {cmd: PushWithPushSnippet} {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      return {cmd: cmd as unknown as PushWithPushSnippet}
    }

    it('reads the snippet’s current revision first, then PUTs the payload and that revision as a precondition', async () => {
      // Named already at its canonical `<id>-<slug>` form so pushSnippet's post-write rename is
      // a no-op; only the revision/precondition plumbing is under test here.
      const localSnippet = {...snippet, path: join(dir, '8-demo.php')}

      const {cmd} = makeCmd()
      const get = vi.fn().mockResolvedValueOnce({id: 8, name: 'demo', revision: 'rev-1'})
      const put = vi.fn().mockResolvedValueOnce({})
      cmd.wpClient = {get, post: vi.fn(), put}

      // The plan reads it, the write sends it back.
      await cmd.planRefusals([localSnippet], () => '8')
      await cmd.pushSnippet(localSnippet)

      expect(get).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/8`)
      expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/8`, expect.objectContaining({expectedRevision: 'rev-1'}))
    })

    it('omits expectedRevision when the known id no longer exists remotely (404 on the read)', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php echo 1;')
      const localSnippet = {...snippet, path: join(dir, 'demo.php')}

      const {cmd} = makeCmd()
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const post = vi.fn().mockResolvedValueOnce({id: 99, name: 'demo'})
      const put = vi.fn().mockRejectedValueOnce(notFoundError())
      cmd.wpClient = {get, post, put}

      await cmd.pushSnippet(localSnippet)

      const [, putBody] = put.mock.calls[0] as [string, Record<string, unknown>]
      expect(putBody.expectedRevision).toBeUndefined()
      // putOrCreate's own PUT-then-404-fallback-to-POST dance; the POST body must never carry
      // a leftover expectedRevision, it would be meaningless on a create.
      expect(post).toHaveBeenCalledWith(SNIPPETS_ENDPOINT, expect.not.objectContaining({expectedRevision: expect.anything()}))
    })

    it('does nothing in dry-run mode, not even reading the current revision', async () => {
      const {cmd} = makeCmd()
      cmd.dryRun = true
      const get = vi.fn()
      const put = vi.fn()
      cmd.wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await cmd.pushSnippet(snippet, task)

      expect(get).not.toHaveBeenCalled()
      expect(put).not.toHaveBeenCalled()
      expect(task.output).toContain('[dry-run]')
    })

    it('records the failure and rethrows so Listr marks the task failed when the write is refused as stale (412)', async () => {
      const {cmd} = makeCmd()
      const get = vi.fn().mockResolvedValueOnce({id: 8, name: 'demo', revision: 'rev-1'})
      const put = vi
        .fn()
        .mockRejectedValueOnce(new Error('Request failed (412) on .../snippets/8: Snippet 8 changed on WordPress since it was last read.'))
      cmd.wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await expect(cmd.pushSnippet(snippet, task)).rejects.toThrow('412')

      expect(task.output).toContain('Failed to push')
      expect(cmd.failedCount).toBe(1)
    })

    it('records the failure and rethrows when reading the current revision itself fails (not a 404)', async () => {
      const {cmd} = makeCmd()
      const get = vi.fn().mockRejectedValueOnce(new Error('server error', {cause: {response: {statusCode: 500}}}))
      const put = vi.fn()
      cmd.wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      expect(await cmd.planRefusals([snippet], () => '8')).toEqual([])
      await expect(cmd.pushSnippet(snippet, task)).rejects.toThrow('server error')

      expect(put).not.toHaveBeenCalled()
      expect(task.output).toContain('Failed to push')
      expect(cmd.failedCount).toBe(1)
    })
  })

  describe('pushSnippet: sidecar id checks', () => {
    const mine: Snippet = {
      active: false,
      code: '<?php echo 1;',
      id: 3,
      insertMethod: 'auto',
      location: 'everywhere',
      name: 'Mine',
      path: '',
      priority: 10,
      shortcodeAttributes: [],
      tags: [],
      type: 'php',
    }

    function make(idsUnverified: boolean) {
      writeFileSync(join(dir, '3-mine.php'), '<?php echo 1;')
      const cmd = new Push([], fakeOclifConfig)
      const logs = silenceLogs(cmd)
      const get = vi.fn().mockResolvedValue({id: 3, name: 'Allow smilies', revision: 'r'})
      const put = vi.fn().mockResolvedValue({})
      Object.assign(cmd, {idsUnverified, wpClient: {get, post: vi.fn(), put}})
      return {cmd: cmd as unknown as PushWithPushSnippet, logs, put}
    }

    it('names the file, the id and both names when refusing an id that may come from another site', async () => {
      const {cmd, put} = make(true)

      const reason =
        '3-mine.php has id 3, but snippet 3 on this site is "Allow smilies", not "Mine": the id may come from another site. Pass --overwrite to replace it anyway.'
      expect(await cmd.planRefusals([{...mine, path: join(dir, '3-mine.php')}], () => '3')).toEqual([{flag: '--overwrite', id: '3', reason}])

      expect(put).not.toHaveBeenCalled()
    })

    it('writes over a differently named snippet when the id is known to come from this site', async () => {
      const {cmd, put} = make(false)
      const local = {...mine, path: join(dir, '3-mine.php')}

      expect(await cmd.planRefusals([local], () => '3')).toEqual([])
      expect(await cmd.pushSnippet(local)).toBe(3)
      expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/3`, expect.objectContaining({expectedRevision: 'r', name: 'Mine'}))
    })

    it('pushes a snippet whose name matches the site one even when the id is unverified', async () => {
      const {cmd, put} = make(true)

      expect(await cmd.pushSnippet({...mine, name: 'Allow smilies', path: join(dir, '3-mine.php')})).toBe(3)
      expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/3`, expect.objectContaining({name: 'Allow smilies'}))
    })

    it('refuses to move a snippet out of a site location snippet pull refuses, unless --overwrite', async () => {
      const {cmd, put} = make(false)
      ;(cmd as unknown as {wpClient: {get: ReturnType<typeof vi.fn>}}).wpClient.get.mockResolvedValue({
        id: 3,
        location: 'before_content',
        name: 'Mine',
        revision: 'r',
      })

      const local = {...mine, path: join(dir, '3-mine.php')}
      expect(await cmd.planRefusals([local], () => '3')).toEqual([
        {
          flag: '--overwrite',
          id: '3',
          reason:
            '3-mine.php: snippet 3 is at "before_content" on this site, a location with no Loopress equivalent: pushing would move it to "everywhere". Pass --overwrite to move it anyway.',
        },
      ])
      expect(put).not.toHaveBeenCalled()

      Object.assign(cmd, {overwrite: true})
      expect(await cmd.planRefusals([local], () => '3')).toEqual([])
      expect(await cmd.pushSnippet(local)).toBe(3)
      expect(put).toHaveBeenCalled()
    })

    it('returns the known id on a dry run without a task to report to', async () => {
      const {cmd, put} = make(true)
      cmd.dryRun = true

      expect(await cmd.pushSnippet({...mine, path: join(dir, '3-mine.php')})).toBe(3)
      expect(put).not.toHaveBeenCalled()
    })
  })

  describe('pushSnippet payload', () => {
    it('sends every snippet field, strips the PHP opening tag, and pushes a missing description empty', async () => {
      writeFileSync(join(dir, '8-demo.php'), '<?php echo 1;')
      const localSnippet: Snippet = {
        active: true,
        code: '<?php echo 1;',
        id: 8,
        insertMethod: 'shortcode',
        location: 'frontend',
        name: 'demo',
        path: join(dir, '8-demo.php'),
        priority: 5,
        shortcodeAttributes: ['a'],
        tags: ['t'],
        type: 'php',
      }
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      const get = vi.fn().mockRejectedValueOnce(notFoundError())
      const put = vi.fn().mockResolvedValueOnce({})
      ;(cmd as unknown as PushWithPushSnippet).wpClient = {get, post: vi.fn(), put}
      const task = {output: ''}

      await (cmd as unknown as PushWithPushSnippet).pushSnippet(localSnippet, task)

      expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/8`, {
        active: true,
        code: 'echo 1;',
        description: '',
        insertMethod: 'shortcode',
        location: 'frontend',
        name: 'demo',
        priority: 5,
        shortcodeAttributes: ['a'],
        tags: ['t'],
        type: 'php',
      })
      expect(task.output).toBe('Pushed: demo')
    })

    it('reports the snippet name through task.output in dry-run mode and returns its known id', async () => {
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)
      ;(cmd as unknown as PushWithPushSnippet).dryRun = true
      const task = {output: ''}

      const id = await (cmd as unknown as PushWithPushSnippet).pushSnippet(
        {
          active: false,
          code: '',
          id: 3,
          insertMethod: 'auto',
          location: 'everywhere',
          name: 'demo',
          path: join(dir, '3-demo.php'),
          priority: 10,
          shortcodeAttributes: [],
          tags: [],
          type: 'php',
        },
        task,
      )

      expect(id).toBe(3)
      expect(task.output).toBe('[dry-run] Would push: demo')
    })
  })

  describe('ensureCanonicalFilename sidecar read errors', () => {
    const demo: Snippet = {
      active: false,
      code: '',
      insertMethod: 'auto',
      location: 'everywhere',
      name: 'demo',
      path: '',
      priority: 10,
      shortcodeAttributes: [],
      tags: [],
      type: 'php',
    }

    it('keeps the sidecar keys it does not know and ends the file with a newline', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php echo 1;')
      writeFileSync(join(dir, 'demo.json'), JSON.stringify({custom: 'kept', name: 'old'}))

      await ensureCanonicalFilename({...demo, path: join(dir, 'demo.php')}, 9, 'demo')

      expect(readFileSync(join(dir, '9-demo.json'), 'utf8')).toBe(JSON.stringify({custom: 'kept', id: 9, name: 'demo', type: 'php', active: false, location: 'everywhere'}, null, 2) + '\n')
      expect(existsSync(join(dir, 'demo.json'))).toBe(false)
    })

    it('writes the id to the current sidecar, newline-terminated, when the name is already canonical', async () => {
      writeFileSync(join(dir, '9-demo.php'), '<?php echo 1;')

      await ensureCanonicalFilename({...demo, path: join(dir, '9-demo.php')}, 9, 'demo')

      expect(readFileSync(join(dir, '9-demo.json'), 'utf8')).toBe(JSON.stringify({id: 9, name: 'demo', type: 'php', active: false, location: 'everywhere'}, null, 2) + '\n')
    })

    it('replaces the sidecar instead of rewriting it in place, so an interruption never truncates it', async () => {
      writeFileSync(join(dir, '9-demo.php'), '<?php echo 1;')
      writeFileSync(join(dir, '9-demo.json'), '{"name":"old"}')
      // A hard link sees an in-place write, not a rename over the file.
      linkSync(join(dir, '9-demo.json'), join(dir, 'witness.txt'))

      await ensureCanonicalFilename({...demo, path: join(dir, '9-demo.php')}, 9, 'demo')

      expect(readFileSync(join(dir, 'witness.txt'), 'utf8')).toBe('{"name":"old"}')
      expect(readJson(join(dir, '9-demo.json'))).toEqual({active: false, id: 9, location: 'everywhere', name: 'demo', type: 'php'})
    })

    it('ignores a sidecar that is valid JSON but not an object', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php echo 1;')
      writeFileSync(join(dir, 'demo.json'), JSON.stringify('ab'))

      await ensureCanonicalFilename({...demo, path: join(dir, 'demo.php')}, 9, 'demo')

      expect(readJson(join(dir, '9-demo.json'))).toEqual({active: false, id: 9, location: 'everywhere', name: 'demo', type: 'php'})
    })

    it('rethrows a malformed sidecar instead of overwriting it', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php echo 1;')
      writeFileSync(join(dir, 'demo.json'), '{broken')

      await expect(ensureCanonicalFilename({...demo, path: join(dir, 'demo.php')}, 9, 'demo')).rejects.toThrow(SyntaxError)

      expect(readdirSync(dir).toSorted(byName)).toEqual(['demo.json', 'demo.php'])
    })

    it('rethrows a sidecar read error other than a missing file', async () => {
      writeFileSync(join(dir, 'demo.php'), '<?php echo 1;')
      // A directory where the sidecar should be makes readFile fail with EISDIR, not ENOENT.
      mkdirSync(join(dir, 'demo.json'))
      const cmd = new Push([], fakeOclifConfig)
      silenceLogs(cmd)

      await expect(
        (cmd as unknown as PushWithEnsureCanonicalFilename).ensureCanonicalFilename(
          {
            active: false,
            code: '',
            insertMethod: 'auto',
            location: 'everywhere',
            name: 'demo',
            path: join(dir, 'demo.php'),
            priority: 10,
            shortcodeAttributes: [],
            tags: [],
            type: 'php',
          },
          9,
          'demo',
        ),
      ).rejects.toThrow(/EISDIR/u)
      expect(existsSync(join(dir, 'demo.php'))).toBe(true)
    })
  })

  describe('run', () => {
    class TestPush extends Push {
      protected override async guardProductionPush(): Promise<void> {}
      protected override async recordDeployment(): Promise<void> {}

      setup(config: LoopressLocalConfig, siteConfig: EnvironmentConfig) {
        this.localConfig = config
        this.siteConfig = siteConfig
        this.dryRun = false
      }
    }

    function makeRunCmd(
      options: {argv?: string[]; env?: string; existing?: Record<string, unknown>; failListing?: number; remote?: Array<Record<string, unknown>>} = {},
    ) {
      const argv = options.argv ?? []
      const cmd = new TestPush(argv.filter((a) => a === '--no-prune' || a === '--prune'), fakeOclifConfig)
      cmd.setup({rootDir: dir}, makeEnv(options.env ?? 'production', 'https://acme.com'))
      Object.assign(cmd, {dryRun: argv.includes('--dry-run'), overwrite: argv.includes('--overwrite'), yes: argv.includes('--yes')})
      const logs = silenceLogs(cmd)
      let listings = 0
      const get = vi.fn().mockImplementation(async (url: string) => {
        if (url === SNIPPETS_ENDPOINT && ++listings === options.failListing) throw new Error('listing down')
        if (url === SNIPPETS_ENDPOINT) return options.remote ?? []
        const found = options.existing?.[url.split('/').pop() ?? '']
        if (found !== undefined) return found
        throw notFoundError()
      })
      const post = vi.fn().mockResolvedValue({id: 42, name: 'Hello'})
      const put = vi.fn().mockResolvedValue({})
      const del = vi.fn().mockResolvedValue({})
      ;(cmd as unknown as {wpClient: unknown}).wpClient = {delete: del, get, post, put}
      return {cmd, del, logs, post, put}
    }

    function writeSnippet(base: string, meta: Record<string, unknown>): void {
      mkdirSync(join(dir, 'snippets'), {recursive: true})
      writeFileSync(join(dir, 'snippets', `${base}.php`), '<?php echo 1;')
      writeFileSync(join(dir, 'snippets', `${base}.json`), JSON.stringify(meta))
    }

    it('pushes every local snippet, returns their ids, and reports success', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      writeSnippet('hello', {name: 'Hello', type: 'php'})
      const {cmd, logs, post, put} = makeRunCmd()

      const result = await cmd.run()

      expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/7`, expect.objectContaining({name: 'Existing'}))
      expect(post).toHaveBeenCalledWith(SNIPPETS_ENDPOINT, expect.objectContaining({name: 'Hello'}))
      expect(result.status).toBe('success')
      expect(result.pushed).toEqual(expect.arrayContaining([{id: 7, name: 'Existing'}, {id: 42, name: 'Hello'}]))
      expect(result.pushed).toHaveLength(2)
      expect(existsSync(join(dir, 'snippets', '42-hello.php'))).toBe(true)
      expect(logs.log).toHaveBeenCalledWith('Pushing snippets to https://acme.com')
      expect(logs.log).toHaveBeenCalledWith(`Snippets path: ${join(dir, 'snippets')}`)
      expect(logs.log).toHaveBeenCalledWith('Found 2 snippets to push')
      expect(logs.log).toHaveBeenCalledWith('All snippets pushed.')
      expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Left'))
    })

    describe('a snippet the site does not activate', () => {
      const pushed = async (answers: Array<Record<string, unknown>>, meta: Record<string, unknown>) => {
        writeSnippet('7-existing', {active: true, name: 'Existing', type: 'php', ...meta})
        const run = makeRunCmd({existing: {7: {id: 7, name: 'Existing', revision: 'r0'}}})
        const write = meta.id === undefined ? run.post : run.put
        for (const answer of answers) write.mockResolvedValueOnce(answer)
        return {...run, result: await run.cmd.run().catch((error: unknown) => error)}
      }

      it('fails with the reason the site gives', async () => {
        const refused = {active: false, activationError: 'Cannot redeclare function strlen. (line 1)', id: 7, revision: 'r1'}
        const {cmd, result} = await pushed([refused, refused], {id: 7})

        expect(result).toEqual(expect.objectContaining({message: '1 snippet failed to push.'}))
        expect([...(cmd as unknown as {collectedWarnings: Set<string>}).collectedWarnings].join('\n')).toContain(
          'Failed to push Existing: the site saved it but refused to activate it: Cannot redeclare function strlen. (line 1)',
        )
      })

      it('writes an update a second time, alone on the site, before calling it refused', async () => {
        const {put, result} = await pushed([
          {active: false, activationError: 'Cannot redeclare function mine. (line 1)', id: 7, revision: 'r1'},
          {active: true, id: 7, revision: 'r2'},
        ], {id: 7})

        expect(result).toEqual(expect.objectContaining({status: 'success'}))
        expect(put).toHaveBeenCalledTimes(2)
        expect(put).toHaveBeenNthCalledWith(1, `${SNIPPETS_ENDPOINT}/7`, expect.objectContaining({expectedRevision: 'r0'}))
        expect(put).toHaveBeenNthCalledWith(2, `${SNIPPETS_ENDPOINT}/7`, expect.objectContaining({expectedRevision: 'r1'}))
      })

      it('keeps the id of a created one, still active in the sidecar, so the next push updates it', async () => {
        const {post, result} = await pushed([{active: false, id: 42, name: 'Existing'}], {})

        expect(result).toBeInstanceOf(Error)
        expect(post).toHaveBeenCalledTimes(1)
        expect(readJson(join(dir, 'snippets'), '42-existing.json')).toMatchObject({active: true, id: 42})
      })

      it('reports a saved but refused snippet as written too', async () => {
        const {cmd} = await pushed([{active: false, id: 42, name: 'Existing'}], {})

        const {partialPush} = cmd as unknown as {partialPush: {failed: string[]; written: string[]}}
        expect(partialPush.failed).toHaveLength(1)
        expect(partialPush.written).toEqual(partialPush.failed)
      })

      it('reports the first write when the second one fails', async () => {
        writeSnippet('7-existing', {active: true, id: 7, name: 'Existing', type: 'php'})
        const {cmd, put} = makeRunCmd({existing: {7: {id: 7, name: 'Existing', revision: 'r0'}}})
        put.mockResolvedValueOnce({active: false, id: 7, revision: 'r1'}).mockRejectedValueOnce(new Error('network down'))

        await expect(cmd.run()).rejects.toThrow('failed to push')

        expect((cmd as unknown as {partialPush: {written: string[]}}).partialPush.written).toHaveLength(1)
      })

      it('accepts an inactive snippet the site keeps inactive', async () => {
        const {put, result} = await pushed([{active: false, id: 7}], {active: false, id: 7})

        expect(result).toEqual(expect.objectContaining({status: 'success'}))
        expect(put).toHaveBeenCalledTimes(1)
      })
    })

    it.each([
      ['code-snippets', 'frontend'],
      ['insert-headers-and-footers', 'header'],
      // A plugin from before `snippetPlugin`.
      [undefined, 'header'],
    ])('places a CSS snippet without a location where %s takes it', async (snippetPlugin, location) => {
      mkdirSync(join(dir, 'snippets'))
      writeFileSync(join(dir, 'snippets', 'style.css'), 'a {}')
      const {cmd, post} = makeRunCmd()
      const {wpClient} = cmd as unknown as {wpClient: {get: (url: string) => Promise<unknown>}}
      const {get} = wpClient
      wpClient.get = async (url) => (url === CAPABILITIES_ENDPOINT ? makeCapabilities({integrations: {snippetPlugin}}) : get(url))

      await cmd.run()

      expect(post).toHaveBeenCalledWith(SNIPPETS_ENDPOINT, expect.objectContaining({location, type: 'css'}))
      expect(readJson(join(dir, 'snippets'), '42-hello.json')).toMatchObject({location})
    })

    it('titles each push task with the snippet name', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd} = makeRunCmd()
      const runPushTasks = vi.spyOn(cmd as unknown as {runPushTasks: (items: Snippet[], label: (s: Snippet) => string) => Promise<void>}, 'runPushTasks')

      await cmd.run()

      const [items, label] = runPushTasks.mock.calls[0] ?? []
      expect(items?.map((item) => label?.(item))).toEqual(['Existing'])
    })

    it('prunes site snippets with no local file', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd, del} = makeRunCmd({
        argv: ['--yes', '--prune'],
        remote: [{id: 7, name: 'Existing'}, {id: 9, name: 'Gone'}],
      })

      const result = await cmd.run()

      expect(del).toHaveBeenCalledTimes(1)
      expect(del).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/9`)
      expect(result.pruned).toEqual([{id: 9, name: 'Gone'}])
    })

    it('saves the undo point before it prunes', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd, del} = makeRunCmd({
        argv: ['--yes', '--prune'],
        remote: [{id: 7, name: 'Existing'}, {id: 9, name: 'Gone'}],
      })
      const saved: Array<{deleted: number; ids: string[]}> = []
      vi.spyOn(cmd as unknown as {saveBeforeWriting(ids: string[]): Promise<void>}, 'saveBeforeWriting').mockImplementation(async (ids) => {
        saved.push({deleted: del.mock.calls.length, ids})
      })

      await cmd.run()

      expect(saved.at(-1)).toEqual({deleted: 0, ids: ['9']})
      expect(del).toHaveBeenCalledOnce()
    })

    it('keeps site-only snippets by default and names them once', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd, del, logs} = makeRunCmd({remote: [{id: 7, name: 'Existing'}, {id: 9, name: 'Gone'}]})

      const result = await cmd.run()

      expect(del).not.toHaveBeenCalled()
      expect(result.pruned).toEqual([])
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Left 1 site snippet in place, not present locally: 9 "Gone"'))
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('--prune'))
    })

    it('keeps site snippets with --no-prune', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd, del} = makeRunCmd({argv: ['--no-prune'], remote: [{id: 9, name: 'Gone'}]})

      await cmd.run()

      expect(del).not.toHaveBeenCalled()
    })

    it('lists what it would prune on a dry run and deletes nothing', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd, del, logs} = makeRunCmd({argv: ['--dry-run', '--prune'], remote: [{id: 9, name: 'Gone'}]})

      const result = await cmd.run()

      expect(del).not.toHaveBeenCalled()
      expect(result.pruned).toEqual([{id: 9, name: 'Gone'}])
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('[dry-run] Would prune 1 snippet'))
    })

    it('refuses to prune when the directory holds no snippet but the site does', async () => {
      mkdirSync(join(dir, 'snippets'), {recursive: true})
      const {cmd, del} = makeRunCmd({argv: ['--yes', '--prune'], remote: [{id: 9, name: 'Gone'}]})

      await expect(cmd.run()).rejects.toThrow('Refusing to prune')
      expect(del).not.toHaveBeenCalled()
    })

    it('is a no-op on an empty directory and an empty site', async () => {
      mkdirSync(join(dir, 'snippets'), {recursive: true})
      const {cmd, del} = makeRunCmd({argv: ['--yes', '--prune']})

      const result = await cmd.run()

      expect(result.status).toBe('success')
      expect(del).not.toHaveBeenCalled()
    })

    it('does not prune when a local file could not be read', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      writeFileSync(join(dir, 'snippets', '9-gone.php'), '<?php echo 1;')
      writeFileSync(join(dir, 'snippets', '9-gone.json'), '{broken')
      const {cmd, del} = makeRunCmd({argv: ['--yes', '--prune'], remote: [{id: 9, name: 'Gone'}]})

      await expect(cmd.run()).rejects.toThrow('1 file left out')

      expect(del).not.toHaveBeenCalled()
    })

    it('refuses a sidecar id that is another snippet on a site it never pushed to', async () => {
      writeSnippet('3-mine', {id: 3, name: 'Mine', type: 'php'})
      const {cmd, put} = makeRunCmd({
        argv: ['--no-prune'],
        existing: {'3': {id: 3, name: 'Allow smilies', revision: 'r'}},
      })

      await expect(cmd.run()).rejects.toThrow('failed to push')
      expect(put).not.toHaveBeenCalled()
    })

    it('replaces that snippet with --overwrite', async () => {
      writeSnippet('3-mine', {id: 3, name: 'Mine', type: 'php'})
      const {cmd, put} = makeRunCmd({
        argv: ['--no-prune', '--overwrite'],
        existing: {'3': {id: 3, name: 'Allow smilies', revision: 'r'}},
      })

      await cmd.run()

      expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/3`, expect.objectContaining({name: 'Mine'}))
    })

    it('returns a dry-run status without writing or reporting success', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd, logs, post, put} = makeRunCmd()
      ;(cmd as unknown as {dryRun: boolean}).dryRun = true
      ;(cmd as unknown as {wpClient: {get: unknown}}).wpClient.get = vi.fn().mockResolvedValue([])

      const result = await cmd.run()

      expect(result).toEqual({changes: [{id: '7', status: 'created'}], pruned: [], pushed: [{id: 7, name: 'Existing'}], status: 'dry-run'})
      expect(post).not.toHaveBeenCalled()
      expect(put).not.toHaveBeenCalled()
      expect(logs.log).not.toHaveBeenCalledWith('All snippets pushed.')
    })

    it('errors with the failed count instead of reporting success', async () => {
      writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
      const {cmd, logs, put} = makeRunCmd()
      put.mockRejectedValue(new Error('boom'))

      await expect(cmd.run()).rejects.toThrow('1 snippet failed to push.')
      expect(logs.log).not.toHaveBeenCalledWith('All snippets pushed.')
    })

    it('names the site snippets it leaves in place when the snippets directory is gone', async () => {
      const {cmd, del, logs} = makeRunCmd({remote: [{id: 9, name: 'Gone'}]})

      const result = await cmd.run()

      expect(result.status).toBe('success')
      expect(del).not.toHaveBeenCalled()
      expect(logs.log).toHaveBeenCalledWith(expect.stringContaining('Left 1 site snippet in place, not present locally: 9 "Gone". Delete them with --prune'))
      // Nothing written: the drift baseline of the last real push stays.
      expect(existsSync(join(dir, '.loopress'))).toBe(false)
    })

    it('refuses to prune every site snippet when the snippets directory is gone', async () => {
      const {cmd, del} = makeRunCmd({argv: ['--yes', '--prune'], remote: [{id: 9, name: 'Gone'}]})

      await expect(cmd.run()).rejects.toThrow('Refusing to prune')
      expect(del).not.toHaveBeenCalled()
    })

    it('errors cleanly when the snippets path cannot be read as a directory', async () => {
      writeFileSync(join(dir, 'snippets'), '')
      const {cmd} = makeRunCmd()

      await expect(cmd.run()).rejects.toThrow(/Error loading snippets/u)
    })

    describe('prune and site-only report', () => {
      beforeEach(() => {
        vi.mocked(isInteractive).mockReturnValue(false)
        vi.mocked(confirm).mockReset()
      })

      afterEach(() => {
        activateExclusions({config: {}, cwd: dir, envName: 'production', honors: false})
      })

      it('keeps the id a new snippet was created under, and prunes only the others', async () => {
        writeSnippet('hello', {name: 'Hello', type: 'php'})
        const {cmd, del, logs} = makeRunCmd({argv: ['--yes', '--prune'], env: 'staging', remote: [{id: 42, name: 'Hello'}, {id: 9, name: 'Gone'}, {id: 10, name: 'Old'}]})

        const result = await cmd.run()

        expect(del.mock.calls).toEqual([[`${SNIPPETS_ENDPOINT}/9`], [`${SNIPPETS_ENDPOINT}/10`]])
        expect(result.pruned).toEqual([{id: 9, name: 'Gone'}, {id: 10, name: 'Old'}])
        expect(confirm).not.toHaveBeenCalled()
        expect(logs.log).toHaveBeenCalledWith('Pruned 2 snippets on https://acme.com not present locally: 9 "Gone", 10 "Old"')
        expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Left'))
      })

      it('prunes nothing and says nothing about it when every site snippet is local', async () => {
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        const {cmd, del, logs} = makeRunCmd({argv: ['--yes', '--prune'], env: 'staging', remote: [{id: 7, name: 'Existing'}]})

        const result = await cmd.run()

        expect(result.pruned).toEqual([])
        expect(del).not.toHaveBeenCalled()
        expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Prune'))
        expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Left'))
      })

      it('lists every site-only snippet it leaves in place, comma separated', async () => {
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        const {cmd, logs} = makeRunCmd({remote: [{id: 9, name: 'Gone'}, {id: 10, name: 'Old'}]})

        await cmd.run()

        expect(logs.log).toHaveBeenCalledWith(
          'Left 2 site snippets in place, not present locally: 9 "Gone", 10 "Old". Delete them with --prune, or `lps snippet rm <id>`.',
        )
      })

      it('warns and still succeeds when the site snippets cannot be listed for the report', async () => {
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        // The first listing is the before-push state, the second the site-only report.
        const {cmd, logs} = makeRunCmd({failListing: 2})

        const result = await cmd.run()

        expect(result.status).toBe('success')
        expect(logs.warn).toHaveBeenCalledWith('Could not list the site snippets to report: listing down')
      })

      it('neither prunes nor reports site-only snippets when a local file could not be read', async () => {
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        writeFileSync(join(dir, 'snippets', '9-gone.php'), '<?php echo 1;')
        writeFileSync(join(dir, 'snippets', '9-gone.json'), '{broken')

        const report = makeRunCmd({remote: [{id: 9, name: 'Gone'}]})
        await expect(report.cmd.run()).rejects.toThrow('1 file left out')
        expect(report.logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Left'))

        const prune = makeRunCmd({argv: ['--yes', '--prune'], remote: [{id: 9, name: 'Gone'}]})
        await expect(prune.cmd.run()).rejects.toThrow('1 file left out')
        expect(prune.logs.warn).toHaveBeenCalledWith("Not pruning: 1 local file could not be read, so the site's snippets cannot be compared safely.")
      })

      it('does not warn about pruning when an unreadable file leaves nothing to prune anyway', async () => {
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        writeFileSync(join(dir, 'snippets', '9-gone.php'), '<?php echo 1;')
        writeFileSync(join(dir, 'snippets', '9-gone.json'), '{broken')
        const {cmd, logs} = makeRunCmd({argv: ['--yes', '--prune'], remote: [{id: 7, name: 'Existing'}]})

        await expect(cmd.run()).rejects.toThrow('1 file left out')
        expect(logs.warn).not.toHaveBeenCalledWith(expect.stringContaining('Not pruning'))
      })

      it('names the path and the way out when refusing to prune everything', async () => {
        mkdirSync(join(dir, 'snippets'), {recursive: true})
        const {cmd} = makeRunCmd({argv: ['--yes', '--prune'], remote: [{id: 9, name: 'Gone'}]})

        await expect(cmd.run()).rejects.toThrow(
          `Refusing to prune: ${join(dir, 'snippets')} is missing or holds no snippet, so every snippet on https://acme.com would be deleted. Check the path, or push without --prune.`,
        )
      })

      it('never prunes nor reports a site snippet whose local file is excluded for this environment', async () => {
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        writeSnippet('5-excluded', {id: 5, name: 'Excluded', type: 'php'})
        writeFileSync(join(dir, 'snippets', 'notes.txt'), 'no id prefix')
        activateExclusions({
          config: {environments: {production: {exclude: ['snippets/5-*', 'snippets/notes.*']}}, rootDir: dir},
          cwd: dir,
          envName: 'production',
          honors: true,
        })
        const {cmd, del, logs} = makeRunCmd({argv: ['--yes', '--prune'], remote: [{id: 5, name: 'Excluded'}, {id: 7, name: 'Existing'}, {id: 9, name: 'Gone'}]})

        const result = await cmd.run()

        expect(result.pushed).toEqual([{id: 7, name: 'Existing'}])
        expect(del.mock.calls).toEqual([[`${SNIPPETS_ENDPOINT}/9`]])
        expect(logs.log).not.toHaveBeenCalledWith(expect.stringContaining('Left'))
      })

      it('refuses to prune production without --yes in a non-interactive shell', async () => {
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        const {cmd, del} = makeRunCmd({argv: ['--prune'], remote: [{id: 9, name: 'Gone'}]})

        await expect(cmd.run()).rejects.toThrow(
          'Pushing would prune 1 site snippet but stdin is not a TTY. Re-run with --yes to confirm, or without --prune.',
        )
        expect(del).not.toHaveBeenCalled()
      })

      it('asks before pruning production at a terminal, and keeps everything on no', async () => {
        vi.mocked(isInteractive).mockReturnValue(true)
        vi.mocked(confirm).mockResolvedValue(false)
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        const {cmd, del, logs} = makeRunCmd({argv: ['--prune'], remote: [{id: 9, name: 'Gone'}]})

        const result = await cmd.run()

        expect(confirm).toHaveBeenCalledWith({default: false, message: 'Prune 1 snippet on https://acme.com not present locally: 9 "Gone"?'})
        expect(result.pruned).toEqual([])
        expect(del).not.toHaveBeenCalled()
        expect(logs.log).toHaveBeenCalledWith('Kept the site snippets, nothing pruned.')
      })

      it('prunes production once the prompt is accepted', async () => {
        vi.mocked(isInteractive).mockReturnValue(true)
        vi.mocked(confirm).mockResolvedValue(true)
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        const {cmd, del} = makeRunCmd({argv: ['--prune'], remote: [{id: 9, name: 'Gone'}]})

        const result = await cmd.run()

        expect(del).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/9`)
        expect(result.pruned).toEqual([{id: 9, name: 'Gone'}])
      })

      it('prunes a non-production site without asking', async () => {
        vi.mocked(isInteractive).mockReturnValue(true)
        writeSnippet('7-existing', {id: 7, name: 'Existing', type: 'php'})
        const {cmd, del} = makeRunCmd({argv: ['--prune'], env: 'staging', remote: [{id: 9, name: 'Gone'}]})

        await cmd.run()

        expect(confirm).not.toHaveBeenCalled()
        expect(del).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/9`)
      })

      it('trusts a sidecar id once this environment has a snippet snapshot', async () => {
        await writeSnapshot({afterState: new Map(), beforeState: new Map(), environment: 'production', resource: 'snippet', rootDir: dir})
        writeSnippet('3-mine', {id: 3, name: 'Mine', type: 'php'})
        const {cmd, put} = makeRunCmd({argv: ['--no-prune'], existing: {'3': {id: 3, name: 'Allow smilies', revision: 'r'}}})

        await cmd.run()

        expect(put).toHaveBeenCalledWith(`${SNIPPETS_ENDPOINT}/3`, expect.objectContaining({expectedRevision: 'r', name: 'Mine'}))
      })

      it('renames an updated snippet to the canonical filename of its id', async () => {
        writeSnippet('mine', {id: 3, name: 'Mine', type: 'php'})
        const {cmd} = makeRunCmd({argv: ['--no-prune', '--overwrite'], existing: {'3': {id: 3, name: 'Mine', revision: 'r'}}})

        await cmd.run()

        expect(readdirSync(join(dir, 'snippets')).toSorted(byName)).toEqual(['3-mine.json', '3-mine.php'])
      })
    })
  })
})

// `snippet` needs only what the test is about, the rest is what loadSnippets() fills in.
async function ensureCanonicalFilename(snippet: Partial<Snippet>, id: number, name: string): Promise<void> {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  return (cmd as unknown as PushWithEnsureCanonicalFilename).ensureCanonicalFilename({...LOADED, ...snippet}, id, name)
}

async function loadSnippets(path: string): Promise<Snippet[]> {
  const cmd = new Push([], fakeOclifConfig)
  silenceLogs(cmd)
  ;(cmd as unknown as PushWithPushSnippet).wpClient = {get: vi.fn().mockResolvedValue(makeCapabilities()), post: vi.fn(), put: vi.fn()}
  return (cmd as unknown as PushWithLoadSnippets).loadSnippets(path)
}
