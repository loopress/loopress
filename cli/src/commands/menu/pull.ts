import {Args} from '@oclif/core'
import {Buffer} from 'node:buffer'
import {join} from 'node:path'

import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {jsonFileContent} from '../../adapters/files/write-json-file.js'
import {LoopressCommand} from '../../core/base.js'
import {basenameKey} from '../../core/find-orphaned-files.js'
import {type Menu, MENU_ENDPOINT, MENU_LOCATIONS_ENDPOINT, type MenuLocations} from '../../resources/menu/format.js'

// The reserved local filename for menu locations (see pullMenus()): a menu genuinely slugged
// "menu-locations" would collide with it, so it's skipped rather than silently overwriting that file.
const LOCATIONS_FILE_BASENAME = 'menu-locations'

type MenuPullResult = {path: string; status: 'dry-run' | 'success'}

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to menus directory (overrides project config)'}),
  }

  static override description = 'Pull nav menus and the active theme menu locations from WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps menu pull']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<MenuPullResult> {
    const {args} = await this.parse(Pull)
    const {url} = this.siteConfig
    const path = resolveResourceDir('menu', this.localConfig, args.path)

    this.log(`Pulling nav menus from ${url}`)
    this.log(`Menus path: ${path}`)

    await this.pullMenus(path)
    // Recorded once the locations are saved too: the record covers both.
    if (!this.dryRun) await this.commitLastSeen(path)

    return {path, status: this.dryRun ? 'dry-run' : 'success'}
  }

  // The menus and the locations file go through one pull plan: a refused locations file stops the
  // menus too, as when the guard covered the whole directory.
  private async pullMenus(dir: string): Promise<void> {
    const fetched = await this.wp.get<Menu[]>(MENU_ENDPOINT)
    const remote = fetched.filter((menu) => {
      if (menu.slug === LOCATIONS_FILE_BASENAME) {
        this.warn(`Skipping menu "${menu.slug}": this filename is reserved for ${LOCATIONS_FILE_BASENAME}.json`)
        return false
      }

      return true
    })

    const locationsFile = `${LOCATIONS_FILE_BASENAME}.json`
    const file = join(dir, locationsFile)
    const locations = await this.wp.get<MenuLocations>(MENU_LOCATIONS_ENDPOINT)
    // A theme without nav menu locations has nothing to track: no file of `{}`. An earlier pull
    // from another theme may have left assignments behind: they would read as drift, so it goes.
    const hasLocations = Object.keys(locations).length > 0

    await this.pullDirectory(dir, remote, {
      deferLastSeen: true,
      dryRunMessage: `Would pull ${remote.length} menu(s) to ${dir}`,
      extraFiles: async () => [{content: hasLocations ? Buffer.from(await jsonFileContent(file, locations)) : null, path: locationsFile}],
      // revision/warnings are server bookkeeping, never part of the tracked configuration (see
      // their doc comments on Menu in format.ts): never persisted locally.
      async files(menu) {
        const local: Pick<Menu, 'items' | 'name' | 'slug'> = {items: menu.items, name: menu.name, slug: menu.slug}
        return [{content: await jsonFileContent(join(dir, `${menu.slug}.json`), local), path: `${menu.slug}.json`}]
      },
      orphanReason: `in ${dir} no longer present on WordPress`,
      orphans: {
        keep: new Set(remote.map((menu) => menu.slug)),
        matcher: {extensions: ['.json'], key: (base) => (base === LOCATIONS_FILE_BASENAME ? null : basenameKey(base))},
        resource: 'menu',
        scope: 'menu/',
      },
      pulledMessage: `Pulled ${remote.length} menu(s) to ${dir}`,
      title: (menu) => menu.slug,
    })

    if (this.dryRun) {
      if (hasLocations) this.log(`[dry-run] Would pull locations to ${file}`)
      return
    }

    for (const menu of remote) {
      for (const warning of menu.warnings) this.warn(`${menu.slug}: ${warning}`)
    }

    if (!hasLocations) return
    this.recordWrittenStateId('menu', 'menu-locations')
    this.log(`Pulled locations to ${file}`)
  }
}
