import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {activateExclusions} from '../../../src/adapters/files/exclude.js'
import Push from '../../../src/commands/form/push.js'
import {notFoundError} from '../../helpers/http-error.js'
import {outputsOf, resetListrInstances, titlesOf} from '../../helpers/listr.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'
import {makeEnv} from '../../helpers/project-fixtures.js'

vi.mock('listr2', async () => {
  const {createListrMock} = await import('../../helpers/listr.js')
  return createListrMock()
})

type Form = Record<string, unknown>

const form = (id: number | undefined, title: string, fields: Form = {}): Form => ({...(id !== undefined && {id}), settings: {form_title: title}, ...fields})

// A site that keeps its forms: `forms` is what it holds, `writes` what it was sent.
describe('form push, against a site that keeps its forms', () => {
  let dir: string
  let forms: Map<number, Form>
  let nextId: number
  let writes: string[]
  let bodies: Form[]

  beforeEach(() => {
    resetListrInstances()
    dir = mkdtempSync(join(tmpdir(), 'lps-form-run-'))
    mkdirSync(join(dir, 'forms'))
    forms = new Map()
    nextId = 12
    writes = []
    bodies = []
  })

  afterEach(() => {
    rmSync(dir, {force: true, recursive: true})
  })

  const write = (name: string, data: Form): void => {
    writeFileSync(join(dir, 'forms', name), JSON.stringify(data))
  }

  const files = (): string[] => readdirSync(join(dir, 'forms')).toSorted((a, b) => a.localeCompare(b))

  const wpClient = {
    async get(path: string): Promise<unknown> {
      if (path === 'loopress/v1/forms') return forms.values().toArray()
      const found = forms.get(Number(path.split('/').at(-1)))
      if (!found) throw notFoundError()
      return {...found, revision: 'r1'}
    },
    async post(path: string, body: Form): Promise<Form> {
      if (path !== 'loopress/v1/forms') return {}
      writes.push('POST')
      bodies.push(body)
      const created = {...body, id: nextId}
      forms.set(nextId, created)
      nextId += 1
      return created
    },
    async put(path: string, body: Form): Promise<Form> {
      const id = Number(path.split('/').at(-1))
      if (!forms.has(id)) throw notFoundError()
      writes.push(`PUT ${id}`)
      bodies.push(body)
      forms.set(id, {...body, id})
      return body
    },
  }

  function make(internals: Record<string, unknown> = {}) {
    const cmd = new Push([], fakeOclifConfig)
    Object.assign(cmd, {
      async guardProductionPush() {/* tested on its own */},
      localConfig: {rootDir: dir},
      async recordDeployment() {/* no cloud */},
      async reportPushToSite() {/* no push log */},
      siteConfig: makeEnv('staging', 'https://acme.com'),
      wpClient,
      ...internals,
    })
    const {log, warn} = silenceLogs(cmd)
    return {cmd, lines: () => log.mock.calls.map(([line]) => line), warnings: () => warn.mock.calls.map(([line]) => line)}
  }

  it('keeps every local file with --overwrite when a stripped form would take a stale id', async () => {
    write('100-contact.json', form(100, 'Contact'))
    write('z-new.json', form(undefined, 'Contact', {code: '<style>.x{}</style>'}))
    nextId = 100

    await make({overwrite: true}).cmd.run()

    expect(files()).toEqual(['100-contact.json', '101-contact.json'])
  })

  it('prints JSON with --json', () => {
    expect(Push.enableJsonFlag).toBe(true)
  })

  it('writes the forms that differ, by title, and leaves the others', async () => {
    write('1-contact.json', form(1, 'Contact', {fields: {a: 'new'}}))
    write('2-same.json', form(2, 'Same'))
    forms = new Map([[1, form(1, 'Contact')], [2, form(2, 'Same')]])
    const {cmd, lines} = make()

    expect(await cmd.run()).toEqual({path: join(dir, 'forms'), status: 'success'})

    expect(writes).toEqual(['PUT 1'])
    expect(bodies).toEqual([{...form(1, 'Contact', {fields: {a: 'new'}}), expectedRevision: 'r1'}])
    expect(titlesOf(0)).toEqual(['Push Contact'])
    expect(lines()).toContain('forms: 1 unchanged')
    expect(lines().at(-1)).toBe('All forms pushed.')
  })

  it('says so when every form is already there', async () => {
    write('2-same.json', form(2, 'Same'))
    forms.set(2, form(2, 'Same'))
    const {cmd, lines} = make()

    await cmd.run()

    expect(writes).toEqual([])
    expect(lines().at(-1)).toBe('All forms already up to date.')
  })

  it('previews each form on a dry run, a new one by its file name', async () => {
    write('contact.json', form(undefined, 'Contact'))
    write('2-same.json', form(2, 'Same'))
    forms.set(2, form(2, 'Same'))
    const {cmd} = make({dryRun: true})

    expect(await cmd.run()).toEqual({
      changes: expect.arrayContaining([{id: '2', status: 'unchanged'}, {id: 'local:contact', status: 'created'}]),
      path: join(dir, 'forms'),
      status: 'dry-run',
    })
  })

  // The excluded file's name gives no form id, its content does.
  it('does not name an excluded form as left on the site', async () => {
    write('1-contact.json', form(1, 'Contact'))
    write('7-beta.json', form(7, 'Beta'))
    forms = new Map([[1, form(1, 'Contact')], [7, form(7, 'Beta')], [8, form(8, 'Old')]])
    activateExclusions({config: {environments: {staging: {exclude: ['forms/7-beta.json']}}, rootDir: dir}, cwd: dir, envName: 'staging', honors: true})
    const {cmd, warnings} = make()

    try {
      await cmd.run()
    } finally {
      activateExclusions({config: {}, cwd: dir, envName: 'staging', honors: false})
    }

    expect(warnings()).toContain('Left 1 form in place, not present locally: 8 "Old". Delete it in wp-admin.')
  })

  it('writes the id of a created form into its file, and names the file after it', async () => {
    write('contact.json', form(undefined, 'Contact'))

    await make().cmd.run()

    expect(files()).toEqual(['12-contact.json'])
    expect(readFileSync(join(dir, 'forms/12-contact.json'), 'utf8')).toBe('{\n  "settings": {\n    "form_title": "Contact"\n  },\n  "id": 12\n}\n')
  })

  it('keeps the order of a file whose form comes back with the id it had', async () => {
    write('12-contact.json', form(12, 'Contact'))

    await make().cmd.run()

    expect(readFileSync(join(dir, 'forms/12-contact.json'), 'utf8')).toBe('{\n  "id": 12,\n  "settings": {\n    "form_title": "Contact"\n  }\n}\n')
  })

  it('leaves the file alone when the site returns no id for the form it created', async () => {
    write('contact.json', form(undefined, 'Contact'))
    const {cmd} = make({wpClient: {...wpClient, post: async () => ({})}})

    await cmd.run()

    expect(files()).toEqual(['contact.json'])
    expect(readFileSync(join(dir, 'forms/contact.json'), 'utf8')).toBe(JSON.stringify(form(undefined, 'Contact')))
  })

  it('leaves an updated file as it is, but for its name', async () => {
    write('1-old-name.json', form(1, 'Contact', {fields: {a: 'new'}}))
    forms.set(1, form(1, 'Contact'))

    await make().cmd.run()

    expect(files()).toEqual(['1-contact.json'])
    expect(readFileSync(join(dir, 'forms/1-contact.json'), 'utf8')).toBe(JSON.stringify(form(1, 'Contact', {fields: {a: 'new'}})))
  })

  it('never writes a file over a form this push just created with the id it claims', async () => {
    write('a.json', form(undefined, 'First'))
    // Ids from another site: the first is taken by the form created just before, the second is not.
    write('b.json', form(12, 'Second'))
    write('c.json', form(40, 'Third'))

    await make().cmd.run()

    expect(writes).toEqual(['POST', 'POST', 'POST'])
    expect(files()).toEqual(['12-first.json', '13-second.json', '14-third.json'])
    expect(bodies[2]).toMatchObject({id: 40})
  })

  it('refuses two files with the same id before any write, naming both', async () => {
    write('a.json', form(3, 'One'))
    write('b.json', form(3, 'Two'))
    write('c.json', form(undefined, 'Three'))
    write('d.json', form(undefined, 'Four'))

    await expect(make().cmd.run()).rejects.toThrow('a.json and b.json have the same id 3: nothing was pushed. Remove the id from one of them.')
    expect(writes).toEqual([])
  })

  describe('active content the site would strip', () => {
    beforeEach(() => {
      write('1-first.json', form(1, 'First', {fields: {a: 'new'}}))
      write('2-second.json', form(2, 'Second', {fields: {a: '<script>x</script>'}}))
      forms = new Map([[1, form(1, 'First')], [2, form(2, 'Second')]])
    })

    it('is refused first, the other forms are still written', async () => {
      await expect(make().cmd.run()).rejects.toThrow('1 form failed to push.')

      expect(titlesOf(0)).toEqual(['Push Second', 'Push First'])
      expect(outputsOf(0)[0]).toContain('Remove it from the file, or pass --overwrite to push without it.')
      expect(writes).toEqual(['PUT 1'])
    })

    it('is sent with --overwrite, which accepts it', async () => {
      await make({overwrite: true}).cmd.run()

      expect(writes.toSorted((a, b) => a.localeCompare(b))).toEqual(['PUT 1', 'PUT 2'])
      expect(bodies.every((body) => body.allowStripping === true)).toBe(true)
    })
  })

  describe('an id from another site', () => {
    const other = '3-mine.json has id 3, but form 3 on this site is "Newsletter", not "Mine": the id may come from another site. Pass --overwrite to replace it anyway.'

    beforeEach(() => {
      write('3-mine.json', form(3, 'Mine'))
      write('new.json', form(undefined, 'New'))
    })

    it('is refused when the form there has another title', async () => {
      forms.set(3, form(3, 'Newsletter'))

      await expect(make().cmd.run()).rejects.toThrow('1 form failed to push.')

      expect(outputsOf(0).join('\n')).toContain(other)
      expect(writes).toEqual(['POST'])
    })

    it('is refused too when that form appeared after the site was read', async () => {
      const get = async (path: string): Promise<unknown> => (path === 'loopress/v1/forms' ? [] : {...form(3, 'Newsletter'), revision: 'r1'})

      await expect(make({wpClient: {...wpClient, get}}).cmd.run()).rejects.toThrow('1 form failed to push.')

      expect(outputsOf(0).join('\n')).toContain('form 3 on this site is "Newsletter", not "Mine": the id may come from another site. Pass --overwrite to replace it anyway.')
      expect(writes).toEqual(['POST'])
    })

    it('is trusted when the form there has the same title', async () => {
      forms.set(3, form(3, 'Mine', {fields: {a: 'old'}}))

      await make().cmd.run()

      expect(writes).toEqual(['PUT 3', 'POST'])
    })

    it('is trusted once this machine pushed there', async () => {
      forms.set(3, form(3, 'Mine', {fields: {a: 'old'}}))
      await make().cmd.run()
      writes = []
      rmSync(join(dir, 'forms/3-mine.json'))
      write('3-renamed.json', form(3, 'Renamed'))

      await make().cmd.run()

      expect(writes).toEqual(['PUT 3'])
      expect(existsSync(join(dir, 'forms/3-renamed.json'))).toBe(true)
    })
  })
})
