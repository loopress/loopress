import {Args} from '@oclif/core'
import {readFile} from 'node:fs/promises'
import {extname, join} from 'node:path'

import type {ResourceState} from '../../core/diff-state.js'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {type PushChange, PushCommand} from '../../core/push-command.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {getMenuSlug, type Menu, MENU_ENDPOINT, MENU_LOCATIONS, MENU_LOCATIONS_ENDPOINT, menuEndpoint, menuFileProblem, type MenuLocations} from '../../resources/menu/format.js'
import {canonicalMenu} from '../../resources/menu/state.js'
import {errorCode, errorMessage, isRecord} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

// A menu literally slugged "menu-locations" would still collide, but that's far less likely
// than the plain "locations" this used to be (WordPress's own menu-locations feature).
const LOCATIONS_FILENAME = 'menu-locations.json'

// A menu file's id in the menu state (`menu/<slug>`), or undefined when it cannot be read: that
// file is never skipped, its push reports the problem.
async function menuStateId(filePath: string): Promise<string | undefined> {
  try {
    const record: unknown = JSON.parse(await readFile(filePath, 'utf8'))
    const slug = isRecord(record) ? getMenuSlug(record) : null
    return slug === null ? undefined : `menu/${slug}`
  } catch {
    return undefined
  }
}

type MenuPushResult = {changes?: PushChange[]; path: string; status: 'dry-run' | 'success'}

export default class Push extends PushCommand {
  static override args = {
    path: Args.string({description: 'Path to menus directory (overrides project config)'}),
  }

  static override description =
    'Push menus and menu locations to WordPress'

  static override enableJsonFlag = true
  static override examples = ['$ lps menu push']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
  }

  // The site's menus as this push read them, checked (outside edits) and saved for rollback.
  private beforeState: ResourceState | undefined

  async run(): Promise<MenuPushResult> {
    const {args} = await this.parse(Push)
    const {url} = this.siteConfig
    const path = resolveResourceDir('menu', this.localConfig, args.path)

    this.log(`Pushing nav menus to ${url}`)
    this.log(`Menus path: ${path}`)

    const provider = getResourceStateProvider('menu')
    const beforeState = await this.captureBeforePushState(provider, path)
    this.beforeState = beforeState

    const leftOnSite = {covers: (id: string) => id.startsWith('menu/'), label: (id: string) => id.slice('menu/'.length), noun: 'menu', plural: 'menus'}
    await this.applyPush({beforeState, dir: path, failed: (count) => `${pluralize(count, 'menu')} failed to push.`, leftOnSite, leftOutFiles: true, provider}, async () => {
      await this.pushMenus(path)
      await this.pushLocations(path)
    })

    if (this.dryRun) return {changes: this.previewChanges, path, status: 'dry-run'}

    this.log(this.inSync ? 'All nav menus already up to date.' : 'All nav menus pushed.')
    return {path, status: 'success'}
  }

  // The menu's current revision, once it is checked to be the menu this push read when it started.
  private async currentRevision(slug: string): Promise<string | undefined> {
    let current: Menu | undefined
    try {
      current = await this.wp.get<Menu>(menuEndpoint(slug))
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }

    this.refuseChangedDuringPush({
      beforeState: this.beforeState,
      id: `menu/${slug}`,
      label: `menu "${slug}"`,
      now: current === undefined ? undefined : canonicalMenu(current),
      resource: 'menu',
      revision: current?.revision,
    })
    return current?.revision
  }

  private async pushLocations(basePath: string): Promise<void> {
    const file = join(basePath, LOCATIONS_FILENAME)
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return

      throw error
    }

    const unregistered = this.unregisteredOnly(raw)
    if (unregistered) {
      if (unregistered.length > 0) {
        this.warn(`Skipping menu locations the active theme does not register: ${unregistered.join(', ')}. They stay in ${file}.`)
        this.log(`Skipped: ${file} (no location in it is registered by the active theme)`)
      }

      this.countPush(0, 1)
      return
    }

    // Same id as the menu state's (core/resource-state.ts).
    await this.writePlanned({id: () => 'menu-locations', items: [file], plural: 'menu locations', write: async () => this.pushLocationsFile(file, raw)})
  }

  // Written in place, not as a task: a failure is counted and warned about, and the menus' error ends the run.
  private async pushLocationsFile(file: string, raw: string): Promise<boolean> {
    if (this.dryRun) {
      if (this.previewChanges.every((change) => change.id !== 'menu-locations')) this.log(`[dry-run] Would push: ${file}`)
      return true
    }

    try {
      const wanted = MENU_LOCATIONS.parse(JSON.parse(raw))
      // After a theme switch the file may name locations the active theme does not register: the
      // site refuses the whole map for one, so they are left out (the file is kept) and warned about.
      const registered = await this.wp.get<Record<string, unknown>>(MENU_LOCATIONS_ENDPOINT)
      const known: MenuLocations = {}
      const unknown: string[] = []
      for (const [location, slug] of Object.entries(wanted)) {
        if (Object.hasOwn(registered, location)) known[location] = slug
        else unknown.push(location)
      }

      if (unknown.length > 0) this.warn(`Skipping menu locations the active theme does not register: ${unknown.join(', ')}. They stay in ${file}.`)
      if (unknown.length > 0 && Object.keys(known).length === 0) {
        this.log(`Skipped: ${file} (no location in it is registered by the active theme)`)
        return false
      }

      await this.wp.put(MENU_LOCATIONS_ENDPOINT, known)
      this.log(`Pushed: ${file}`)
      return true
    } catch (error) {
      this.failedCount++
      this.warn(`Failed to push ${file}: ${errorMessage(error)}`)
      throw error
    }
  }

  private async pushMenuFile(filePath: string, task?: {output: string}): Promise<boolean> {
    let slug: string
    let name: string
    let items: unknown
    let record: unknown
    try {
      record = JSON.parse(await readFile(filePath, 'utf8'))
    } catch (error) {
      // A file that cannot be read is left out like in every other resource, not a failed push.
      this.skipFile(`Skipping "${filePath}": ${errorMessage(error)}`)
      return false
    }

    // A file that reads but is not a valid menu is refused: a failure, shown and counted as one.
    try {
      if (!isRecord(record)) throw new Error('not a JSON object')

      const recordSlug = getMenuSlug(record)
      if (recordSlug === null) throw new Error('missing or invalid "slug"')

      const problem = menuFileProblem(record)
      if (problem !== null) throw new Error(problem)

      slug = recordSlug
      name = typeof record.name === 'string' ? record.name : ''
      items = record.items
    } catch (error) {
      this.reportTaskFailure(`Refused ${filePath}: ${errorMessage(error)}`, error, task)
    }

    if (this.dryRun) {
      this.wouldPush(filePath, task)

      return true
    }

    try {
      // Read the menu's current revision right before writing it, and send it back as
      // `expectedRevision`: WordPress refuses the write (412) if something else changed the menu
      // in between, instead of this push silently overwriting it (#234). No revision to condition
      // on for a menu that doesn't exist remotely yet (a first push, an upsert create): falls back
      // to today's unconditional write, same as before this existed.
      // That read alone would take in an edit made since this push started (one menu after the
      // other), so the menu is first compared with the state the push checked and saved for
      // rollback: an edit no snapshot holds is never overwritten.
      const expectedRevision = await this.currentRevision(slug)
      const result = await this.wp.post<Menu>(MENU_ENDPOINT, {expectedRevision, items, name, slug})
      this.noteWritten(`menu/${slug}`, result)
      for (const warning of result.warnings) this.collectWarning(`${slug}: ${warning}`)
      if (task) {
        task.output = result.warnings.length > 0 ? `Pushed: ${slug} (warning: ${result.warnings.join('; ')})` : `Pushed: ${slug}`
      }

      return true
    } catch (error) {
      this.reportTaskFailure(`Failed to push ${filePath}: ${errorMessage(error)}`, error, task)
    }
  }

  private async pushMenus(basePath: string): Promise<void> {
    const files = (await readdirTolerant(basePath)).filter((file) => extname(file) === '.json' && file !== LOCATIONS_FILENAME)
    if (files.length === 0) return

    this.log(`Found ${pluralize(files.length, 'menu')} to push`)

    // Unchanged menus are left alone, not written again.
    const ids = new Map(await Promise.all(files.map(async (file) => [file, await menuStateId(join(basePath, file))] as const)))
    await this.writePlanned({
      id: (file) => ids.get(file) ?? `menu/local:${file}`,
      items: files,
      label: (file) => file,
      plural: 'menus',
      write: async (file, task) => this.pushMenuFile(join(basePath, file), task),
    })
  }

  // The locations of a file that has none the active theme registers (`{}`, or a theme switch):
  // nothing to write, as in `lps diff`. Undefined when there is something to push, or when the
  // file or the site could not be read: the push then reports it.
  private unregisteredOnly(raw: string): string[] | undefined {
    const site = this.beforeState ?? this.previewStates?.remote
    if (!site) return undefined
    try {
      const names = Object.keys(MENU_LOCATIONS.parse(JSON.parse(raw)))
      const registered = site.get('menu-locations')
      return names.some((name) => isRecord(registered) && Object.hasOwn(registered, name)) ? undefined : names
    } catch {
      return undefined
    }
  }
}
