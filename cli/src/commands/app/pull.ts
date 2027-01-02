import {Args} from '@oclif/core'
import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {readFile, stat} from 'node:fs/promises'
import {join, posix, resolve, sep} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import pMap from 'p-map'

import type {PlannedFile, PullPlan} from '../../core/pull-plan.js'

import {fileInside} from '../../adapters/files/file-tree.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {writeLastSeen} from '../../adapters/state/last-seen.js'
import {LoopressCommand} from '../../core/base.js'
import {appFolders, sharedNameMessage} from '../../resources/app/folders.js'
import {APP_CONFIG_FILENAME, type AppEntry, type AppFile, deriveEntry, parseAppConfig} from '../../resources/app/manifest.js'
import {errorCode, errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

type RemoteManifest = {
  buildId: string
  crossOrigin?: null | string
  entry: AppEntry
  files: AppFile[]
  mountSelector: string
  name: string
  routing: string
}

type PulledApp = {
  files: number
  name: string
}

type PullResult = {
  orphans: string[]
  pulled: PulledApp[]
  status: 'dry-run' | 'success'
}

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to apps directory (overrides project config)'}),
  }

  static override description = 'Pull single-page app bundles from WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps app pull']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<PullResult> {
    const {args} = await this.parse(Pull)
    const {url} = this.siteConfig
    const path = resolveResourceDir('app', this.localConfig, args.path)

    this.log(`Pulling apps from ${url}`)
    this.log(`Apps path: ${path}`)

    const remoteApps = await this.wp.get<Array<{committed: boolean; name: string}>>('loopress/v1/apps')
    const pullable = remoteApps.filter((app) => app.committed)

    const local = await this.localApps(path)
    // Every local app is an orphan candidate, a folder: only one the site had at the last pull
    // from here is removed.
    const keyed = local.entries().map(([name, folder]) => ({file: folder, key: name})).toArray()
    const keep = new Set(pullable.map((app) => app.name))
    const targets = await Promise.all(pullable.map(async ({name}) => ({folder: await this.folderFor(path, local, name), name})))
    const apps = this.dryRun ? [] : await pMap(targets, async ({folder, name}) => this.planApp(path, folder, name), {concurrency: 1})
    this.refuseAssetsInRemovedFolders(local, keep, apps.flatMap(({files}) => files))
    this.refuseConflictingWrites(apps.flatMap(({files}) => files))
    const plan = await this.pullFiles(path, {
      files: this.dryRun ? undefined : apps.flatMap(({files}) => files),
      noun: 'local app',
      orphans: {keep, keyed, resource: 'app'},
      replace: apps.flatMap(({buildDir}) => buildDir ?? []),
    })
    const {orphans} = plan

    if (this.dryRun) {
      this.log(`[dry-run] Would pull ${pluralize(pullable.length, 'app')} to ${path}`)
      if (orphans.length > 0) {
        this.log(`[dry-run] Would remove ${pluralize(orphans.length, 'local app')}: ${orphans.join(', ')}`)
      }

      return {orphans, pulled: pullable.map((app) => ({files: 0, name: app.name})), status: 'dry-run'}
    }

    for (const {buildId, count, name} of apps) this.log(`  ${name}: ${pluralize(count, 'file')} (build ${buildId})`)
    if (plan.removals.length > 0) this.log(`Removed ${pluralize(plan.removals.length, 'file')} the build on the site does not have: ${plan.removals.join(', ')}`)
    const removed = await this.removeOrphanedFiles(path, orphans, 'no longer on WordPress', 'local app')
    await this.recordApps(plan, removed)

    this.log(`Pulled ${pluralize(apps.length, 'app')} to ${path}`)
    return {orphans, pulled: apps.map(({count, name}) => ({files: count, name})), status: 'success'}
  }

  // The site's entry when a push could not read the same one from the build's index.html: the
  // config must then name it. Undefined when index.html says it all.
  private async explicitEntry({entry, files, name}: RemoteManifest, distDir: string): Promise<AppEntry | undefined> {
    const index = files.find(({path}) => path === 'index.html')
    if (!index) return entry

    const isBuilt = (content: Uint8Array) => createHash('sha256').update(content).digest('hex') === index.sha256
    const indexPath = join(distDir, index.path)
    let html = existsSync(indexPath) ? await readFile(indexPath) : undefined
    if (!html || !isBuilt(html)) {
      const {content} = await this.wp.get<{content: string}>(`loopress/v1/apps/${name}/asset?path=${index.path}`)
      html = Buffer.from(content, 'base64')
    }

    // Edited on the server: it no longer says what the build it came with declared.
    if (!isBuilt(html)) return undefined
    return isDeepStrictEqual(deriveEntry(html.toString('utf8')), {scripts: entry.scripts, styles: entry.styles}) ? undefined : entry
  }

  // Where an app of the site is written: the folder that declares it, one of its own name when none does.
  private async folderFor(path: string, local: ReadonlyMap<string, string>, name: string): Promise<string> {
    const folder = local.get(name)
    if (folder !== undefined) return folder
    // Compared on disk, not by spelling: on a case-insensitive filesystem `BETA` is `beta` too.
    const wanted = await identityOf(join(path, name))
    const held = wanted === undefined ? [] : await Promise.all(local.entries().map(async ([app, taken]) => ({app, identity: await identityOf(join(path, taken))})))
    const holder = held.find(({identity}) => identity === wanted)
    if (holder) this.error(`Cannot pull the app "${name}": the folder ${name} holds the app "${holder.app}" (its ${APP_CONFIG_FILENAME}). Nothing was changed. Rename that folder, then pull again.`)
    return name
  }

  // The folder of each local app, by the name the site knows it by.
  private async localApps(path: string): Promise<Map<string, string>> {
    const {folders, shared} = await appFolders(path)
    if (shared.size > 0) this.error(`${sharedNameMessage(shared)} Nothing was changed.`)
    return folders
  }

  // The files of one app, relative to the apps directory. Its assets are only fetched to be
  // written, one at a time: one the site has with the same SHA-256 is never downloaded.
  private async planApp(path: string, folder: string, name: string): Promise<{buildDir: string | undefined; buildId: string; count: number; files: PlannedFile[]; name: string}> {
    const manifest = await this.wp.get<RemoteManifest>(`loopress/v1/apps/${name}/manifest`)
    const appDir = join(path, folder)
    const configPath = join(appDir, APP_CONFIG_FILENAME)

    // WordPress doesn't know where the app builds to (assetsDir): keep what the local config says,
    // and its entry when it has one. Only refresh what the server is the source of truth for.
    const local = existsSync(configPath) ? parseAppConfig(await readFile(configPath, 'utf8'), appDir) : {}
    const assetsDir = local.assetsDir ?? 'dist'
    const {wp} = this
    const assets = manifest.files.map((file): PlannedFile => ({
      // Normalized ('./dist' is 'dist'): the plan matches it with Git's paths as they are.
      path: fileInside(join(folder, assetsDir), file.path).split(sep).join('/'),
      async read() {
        const {content} = await wp.get<{content: string}>(`loopress/v1/apps/${name}/asset?path=${encodeURIComponent(file.path)}`)
        return Buffer.from(content, 'base64')
      },
      sha256: file.sha256,
    }))
    const config = {
      ...local,
      assetsDir,
      crossOrigin: manifest.crossOrigin ?? undefined, // dropped by JSON.stringify when unset
      entry: local.entry ?? (await this.explicitEntry(manifest, join(appDir, assetsDir))), // same
      mountSelector: manifest.mountSelector,
      name: manifest.name,
      routing: manifest.routing,
    }
    const files = [...assets, {content: Buffer.from(JSON.stringify(config, null, 2) + '\n'), path: `${folder}/${APP_CONFIG_FILENAME}`}]
    return {buildDir: buildDirOf(folder, assetsDir, manifest.files), buildId: manifest.buildId, count: manifest.files.length, files, name}
  }

  // The apps the site holds, and the orphans whose removal was declined: the next pull's
  // orphans. Apps have no outside-edits guard, so no state, only the keys. Best effort.
  private async recordApps(plan: PullPlan, removed: boolean): Promise<void> {
    if (this.planOnly) return
    try {
      await writeLastSeen(resolve(process.cwd(), this.rootDir), 'app', this.siteConfig.name, {keys: [...plan.seenKeys, ...(removed ? [] : plan.orphanKeys)]})
    } catch (error) {
      this.warn(`Could not record what ${this.siteConfig.url} holds for app: ${errorMessage(error)}`)
    }
  }

  // A local app the site does not have may have its folder removed by this pull: assets an
  // `assetsDir` sends there would be deleted right after being written.
  private refuseAssetsInRemovedFolders(local: ReadonlyMap<string, string>, keep: ReadonlySet<string>, files: PlannedFile[]): void {
    for (const [app, folder] of local) {
      if (keep.has(app)) continue
      const file = files.find(({path}) => path.startsWith(`${folder}/`))
      if (file) this.error(`Cannot pull: ${file.path} would go into the folder ${folder}, which holds the app "${app}", not on the site. Nothing was changed. Change the assetsDir that points there, then pull again.`)
    }
  }

  // Two apps whose `assetsDir` lead to one file are written one after the other: unless both have
  // the same bytes there, one of them would silently get the other's.
  private refuseConflictingWrites(files: PlannedFile[]): void {
    const written = new Map<string, string | undefined>()
    for (const file of files) {
      const sha256 = 'sha256' in file ? file.sha256 : undefined
      if (written.has(file.path) && (sha256 === undefined || written.get(file.path) !== sha256)) {
        this.error(`Cannot pull: several apps would write ${file.path} with different content. Nothing was changed. Give each app its own assetsDir, then pull again.`)
      }

      written.set(file.path, sha256)
    }
  }
}

// The build folder a pull replaces as a whole: a file of another build left in it would ship with
// the next push. Never the app's own folder (`assetsDir: "."`), which also holds its config and
// sources, nor one outside it, and nothing when the site lists no file.
function buildDirOf(name: string, assetsDir: string, files: AppFile[]): string | undefined {
  const dir = posix.join(name, assetsDir.split(sep).join('/')).replace(/\/$/u, '')
  return files.length > 0 && dir.startsWith(`${name}/`) ? dir : undefined
}

// What a path points to on disk, undefined when it does not exist.
async function identityOf(path: string): Promise<string | undefined> {
  try {
    const {dev, ino} = await stat(path, {bigint: true})
    return `${dev}:${ino}`
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined
    throw error
  }
}
