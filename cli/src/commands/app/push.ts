import {Args, Flags} from '@oclif/core'
import {existsSync} from 'node:fs'
import {readdir, readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import pMap from 'p-map'

import type {ResourceState} from '../../core/diff-state.js'
import type {PushChange} from '../../core/push-plan.js'

import {withoutExcluded} from '../../adapters/files/exclude.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isNotFoundError} from '../../adapters/wordpress/wp-client.js'
import {PushCommand} from '../../core/push-command.js'
import {buildApp} from '../../resources/app/build.js'
import {appFolders, sharedNameMessage} from '../../resources/app/folders.js'
import {
  APP_CONFIG_FILENAME,
  type AppFile,
  type AppManifest,
  diffFiles,
  isCommitted,
  loadAppManifest,
  type RemoteAppManifest,
} from '../../resources/app/manifest.js'
import {APP_RESOURCE, APP_SNAPSHOT_MAX_BYTES, type AppBundle, type AppBundles, appSnapshotPayload, appsState, manifestState, megabytes, readBundle, replacedBundle} from '../../resources/app/snapshot.js'
import {errorCode, errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

type PushedApp = {
  buildId: string
  name: string
  uploaded: number
}

// `files`: how many files the push would upload. `site`: the build the site holds now, see PushChange.
type AppChange = PushChange & {files?: number}

type PushResult = {
  changes?: AppChange[]
  pushed: PushedApp[]
  status: 'dry-run' | 'success'
}

export default class Push extends PushCommand {
  static override args = {
    name: Args.string({description: 'Push only this app (defaults to every app in the directory)'}),
  }

  static override description =
    'Build and push single-page apps (apps/<name>/) to WordPress'

  static override enableJsonFlag = true

  static override examples = ['$ lps app push', '$ lps app push search', '$ lps app push --no-build']
  static override flags = {
    build: Flags.boolean({
      allowNo: true,
      default: true,
      description: "Run the app's package.json build script before pushing",
    }),
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
  }

  // The apps on the site before this push (see readBeforeState), unset on a dry run.
  private beforeState: ResourceState | undefined
  private build = true
  // What `lps app rollback` needs from this push (see writeAppSnapshot): the apps it created,
  // the bundles it sent, the ones it replaced, and why a replaced one has no copy.
  private readonly buildFailures: string[] = []
  // A dry run's preview, one entry per app.
  private readonly changes: AppChange[] = []
  // Whether a build of this push was committed.
  private committed = false
  private readonly createdApps: string[] = []
  // Every app on the site before this push, committed or not: the others are the ones it creates.
  private readonly existingApps = new Set<string>()
  private missingBundles: Record<string, string> = {}
  // What the apps reached so far are being replaced with.
  private readonly planned: ResourceState = new Map()
  private pushedBundles: AppBundles = {}
  private replacedBundles: Record<string, AppBundle> = {}

  async run(): Promise<PushResult> {
    const {args, flags} = await this.parse(Push)
    this.build = flags.build
    const {url} = this.siteConfig
    const path = resolveResourceDir('app', this.localConfig)

    this.log(`Pushing apps to ${url}`)
    this.log(`Apps path: ${path}`)

    const dirNames = await this.appDirNames(path, args.name)
    this.log(`Found ${pluralize(dirNames.length, 'app')} to push`)

    const pushed: PushedApp[] = []
    this.beforeState = this.dryRun ? undefined : await this.readBeforeState()

    await this.runPushTasks(
      dirNames,
      (dirName) => dirName,
      async (dirName, task) => {
        const result = await this.pushApp(join(path, dirName), dirName, task)
        if (result) pushed.push(result)
      },
    )

    if (this.beforeState) await this.writeAppSnapshot(this.beforeState)

    if (this.failedCount > 0) {
      // The build failure text rides along so `lps push` can tell how to go on without building.
      const details = this.buildFailures.length > 0 ? `\n${this.buildFailures.join('\n')}` : ''
      this.error(`${pluralize(this.failedCount, 'app')} failed to push.${details}`)
    }

    if (this.dryRun) return {changes: this.changes, pushed, status: 'dry-run'}

    await this.recordSuccess()
    this.log(this.inSync ? 'All apps already up to date.' : 'All apps pushed.')
    return {pushed, status: 'success'}
  }

  private async appDirNames(path: string, only?: string): Promise<string[]> {
    let entries
    try {
      entries = withoutExcluded(path, await readdir(path, {withFileTypes: true}), (entry) => entry.name)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        this.error(`Apps directory not found: ${path}. Create ${join(path, '<name>', APP_CONFIG_FILENAME)} first.`)
      }

      throw error
    }

    const names = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => existsSync(join(path, name, APP_CONFIG_FILENAME)))
      .toSorted((a, b) => a.localeCompare(b))

    if (only) {
      if (!names.includes(only)) {
        this.error(`No app "${only}" in ${path} (looked for ${join(only, APP_CONFIG_FILENAME)}).`)
      }

      return [only]
    }

    if (names.length === 0) {
      this.error(`No apps found in ${path}. Each app needs a ${APP_CONFIG_FILENAME} and a built dist/ folder.`)
    }

    // One app on the site: each folder would replace the build of the one before it.
    const {shared} = await appFolders(path)
    if (shared.size > 0) this.error(`${sharedNameMessage(shared)} Nothing was pushed.`)

    return names
  }

  private async buildOrRecord(appDir: string, dirName: string, task?: {output: string}): Promise<void> {
    try {
      await buildApp(appDir, (command) => {
        if (task) task.output = `${dirName}: building (${command})`
      })
    } catch (error) {
      this.buildFailures.push(`${dirName}: ${errorMessage(error)}`)
      throw error
    }
  }

  // Before anything of it is sent: the build this push sends, and whether it creates the app.
  // Without that build the push has no undo point for the app, so it stops unless --overwrite.
  private async keepBundle(distDir: string, manifest: AppManifest): Promise<void> {
    try {
      this.pushedBundles[manifest.name] = {after: await readBundle(distDir, manifest)}
    } catch (error) {
      const reason = `${manifest.name}: could not keep a copy of the bundle for \`lps app rollback\`: ${errorMessage(error)}`
      // Without the site's state the push has no undo point to lose.
      if (this.beforeState) this.stopWithoutUndoPoint(reason)
      else this.warn(reason)
    }

    if (this.beforeState && !this.existingApps.has(manifest.name)) this.createdApps.push(manifest.name)
  }

  // Before the upload overwrites it, the build this push replaces, for `lps app rollback`. A
  // site that cannot give it back only costs that rollback, never the push.
  private async keepReplaced(distDir: string, manifest: AppManifest, task?: {output: string}): Promise<void> {
    const {name} = manifest
    if (!this.beforeState?.has(name)) return

    if (task) task.output = `${name}: keeping a copy of the build it replaces`
    try {
      const bundle = await replacedBundle({
        after: manifest,
        before: this.beforeState.get(name),
        distDir,
        environment: this.siteConfig.name,
        rootDir: resolve(process.cwd(), this.rootDir),
        wp: this.wp,
      })
      if (bundle) this.replacedBundles[name] = bundle
    } catch (error) {
      this.missingBundles[name] = `could not read it from the site: ${errorMessage(error)}`
      this.warn(`${name}: could not keep a copy of the build this push replaces, \`lps app rollback\` cannot put it back: ${errorMessage(error)}`)
    }
  }

  private previewApp({buildId, name}: AppManifest, remote: RemoteAppManifest | undefined, {files, upToDate}: {files: number; upToDate: boolean}, task?: {output: string}): void {
    this.changes.push(upToDate ? {id: name, status: 'unchanged'} : appChange(name, files, remote))
    if (!task) return
    task.output = upToDate
      ? `[dry-run] ${name}: up to date (build ${buildId})`
      : `[dry-run] ${name}: would upload ${pluralize(files, 'file')}, then commit build ${buildId}`
  }

  private async pushApp(appDir: string, dirName: string, task?: {output: string}): Promise<PushedApp | undefined> {
    let manifest: AppManifest
    let distDir: string
    try {
      // Built on dry runs too: the preview diffs dist/, so a stale one would make it lie.
      if (this.build) {
        await this.buildOrRecord(appDir, dirName, task)
      }

      ;({distDir, manifest} = await loadAppManifest(appDir, dirName))
    } catch (error) {
      this.reportTaskFailure(`${dirName}: ${errorMessage(error)}`, error, task)
    }

    const remote = await this.remoteManifest(manifest.name)
    // A site whose files no longer match their stored hashes gets every file again.
    const changed = remote?.intact === false ? manifest.files : diffFiles(manifest.files, remote?.files ?? [])
    const upToDate = isCommitted(manifest, remote)

    if (this.dryRun) {
      this.previewApp(manifest, remote, {files: changed.length, upToDate}, task)
      return undefined
    }

    // Nothing to send: no upload, no commit, no rollback snapshot for this app.
    if (upToDate) {
      this.countPush(0, 1)
      if (task) task.output = `${manifest.name}: already up to date (build ${manifest.buildId})`
      return {buildId: manifest.buildId, name: manifest.name, uploaded: 0}
    }

    this.countPush(1)
    await this.keepReplaced(distDir, manifest, task)
    try {
      await this.keepBundle(distDir, manifest)
      await this.saveAppUndoPoint(manifest)
    } catch (error) {
      this.reportTaskFailure(`${manifest.name}: ${errorMessage(error)}`, error, task)
    }

    await pMap(changed, async (file, index) => {
      if (task) task.output = `${manifest.name}: uploading ${file.path} (${index + 1}/${changed.length})`
      await this.uploadAsset(manifest.name, distDir, file)
    }, {concurrency: 1})

    let committed: {crossOrigin?: null | string}
    try {
      committed = await this.wp.post(`loopress/v1/apps/${manifest.name}/commit`, manifest)
    } catch (error) {
      this.reportTaskFailure(`${manifest.name}: commit failed: ${errorMessage(error)}`, error, task)
    }

    this.committed = true
    this.warnIfCrossOriginIgnored(manifest, committed)

    if (task) task.output = `${manifest.name}: uploaded ${pluralize(changed.length, 'file')}, committed build ${manifest.buildId}`

    return {buildId: manifest.buildId, name: manifest.name, uploaded: changed.length}
  }

  // The apps on the site before this push, the state `lps app rollback` restores. A site that
  // cannot list them only costs the snapshot, never the push.
  private async readBeforeState(): Promise<ResourceState | undefined> {
    try {
      return await appsState(this.wp, this.existingApps)
    } catch (error) {
      this.warn(`Could not read the apps on the site, this push saves no rollback snapshot: ${errorMessage(error)}`)
      return undefined
    }
  }

  private async remoteManifest(name: string): Promise<RemoteAppManifest | undefined> {
    try {
      return await this.wp.get<RemoteAppManifest>(`loopress/v1/apps/${name}/manifest`)
    } catch (error) {
      if (isNotFoundError(error)) return undefined
      throw error
    }
  }

  // Before an app's first file is sent: the upload overwrites the files the site serves. One undo
  // point for the push, saved again with each app it reaches.
  private async saveAppUndoPoint(manifest: AppManifest): Promise<void> {
    if (!this.beforeState || !Object.hasOwn(this.pushedBundles, manifest.name)) return
    this.planned.set(manifest.name, manifestState(manifest))
    await this.saveUndoPoint({
      beforeState: this.beforeState,
      payload: () => Promise.resolve(this.snapshotPayload().payload),
      planned: this.planned,
      resource: APP_RESOURCE,
      writes: this.planned.keys().toArray(),
    })
  }

  private snapshotPayload(): ReturnType<typeof appSnapshotPayload> {
    return appSnapshotPayload({created: this.createdApps, missing: this.missingBundles, pushed: this.pushedBundles, replaced: this.replacedBundles})
  }

  private async uploadAsset(name: string, distDir: string, file: AppFile): Promise<void> {
    const content = (await readFile(join(distDir, file.path))).toString('base64')
    try {
      await this.wp.put(`loopress/v1/apps/${name}/assets`, {content, encoding: 'base64', path: file.path})
    } catch (error) {
      this.reportTaskFailure(`${name}: failed to upload ${file.path}: ${errorMessage(error)}`, error)
    }
  }

  // An older plugin, or an app .htaccess the site owner manages, commits the build without the
  // policy: say so rather than let the app look protected when it is not.
  private warnIfCrossOriginIgnored(manifest: AppManifest, committed?: {crossOrigin?: null | string}): void {
    if (manifest.crossOrigin && committed?.crossOrigin !== manifest.crossOrigin) {
      this.warn(
        `${manifest.name}: crossOrigin "${manifest.crossOrigin}" was not applied: either the Loopress plugin on this site is too old (update it, then push again) or wp-content/loopress/apps/${manifest.name}/.htaccess is managed by hand and was left untouched.`,
      )
    }
  }

  // `lps app rollback`'s restore point. The site cannot give a bundle back once a commit has
  // overwritten its files, so the snapshot keeps the bundles this push sent and the ones it
  // replaced (see keepReplaced and appSnapshotPayload).
  private async writeAppSnapshot(beforeState: ResourceState): Promise<void> {
    if (Object.keys(this.pushedBundles).length === 0) return

    try {
      // No build committed: files may still have been sent, over the ones the site serves.
      if (!this.committed) {
        const sent = new Set(Object.keys(this.pushedBundles))
        if (isDeepStrictEqual(await appsState(this.wp, undefined, sent), beforeState)) await this.dropUndoPoint(APP_RESOURCE)
        return
      }

      const {bytes, overCap, payload} = this.snapshotPayload()
      if (overCap) {
        this.warn(
          `This push's bundles take ${megabytes(bytes)}, above the ${megabytes(APP_SNAPSHOT_MAX_BYTES)} a rollback snapshot keeps: \`lps app rollback\` cannot put back the builds it replaced. ` +
            'Undo it by checking out the previous build in Git and pushing again.',
        )
      }

      await this.completeUndoPoint({afterState: await appsState(this.wp), beforeState, payload, resource: APP_RESOURCE})
    } catch (error) {
      this.warnUncompleted(error)
    }
  }
}

function appChange(id: string, files: number, remote: RemoteAppManifest | undefined): AppChange {
  if (!remote) return {files, id, status: 'created'}
  return {files, id, ...(remote.buildId !== undefined && {site: remote.buildId}), status: 'changed'}
}
