import {confirm} from '@inquirer/prompts'
import {Args} from '@oclif/core'

import type {ResourceState} from '../../core/diff-state.js'

import {formatPageProblems} from '../../adapters/files/html-files.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isInteractive} from '../../adapters/prompts/interactive.js'
import {isClientError, isConflictCode, isStaleRevision} from '../../adapters/wordpress/wp-client.js'
import {ChangedDuringPushError, type PushChange, PushCommand, type PushRefusal} from '../../core/push-command.js'
import {getResourceStateProvider, type ResourceStateProvider} from '../../core/resource-state.js'
import {frontPageNote, type Page, PAGES_ENDPOINT, type PushedPage, readLocalPages} from '../../resources/page/format.js'
import {lastPageRead} from '../../resources/page/state.js'
import {describeTakeover, type UnmanagedPage} from '../../resources/page/takeover.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

type PushResult = {
  changes?: PushChange[]
  pushed: string[]
  rewrites?: boolean
  status: 'dry-run' | 'success'
}

export default class Push extends PushCommand {
  static override args = {
    slug: Args.string({description: 'Push only this page (its file name without .html). Pushes every page when omitted.'}),
  }

  static override description =
    'Push pages (pages/<slug>.html) to WordPress'

  static override enableJsonFlag = true
  static override examples = ['$ lps page push', '$ lps page push legal-notice', '$ lps page push --dry-run', '$ lps page push about --overwrite']
  static override flags = {
    ...PushCommand.dryRunFlag,
    ...PushCommand.yesFlag,
  }

  private beforeState: ResourceState | undefined
  // The revision of each page this push read, '' for a page that was not there. Unset until then.
  private revisions: Map<string, string> | undefined
  // The pages to write that exist on the site without Loopress, by slug.
  private takeovers = new Map<string, UnmanagedPage>()
  // The plugin cannot list those pages, so it cannot give one back: none is taken over.
  private takeoversUnsupported = false

  async run(): Promise<PushResult> {
    const {args} = await this.parse(Push)
    const path = resolveResourceDir('page', this.localConfig)

    this.log(`Pushing pages to ${this.siteConfig.url}`)
    this.log(`Pages path: ${path}`)

    const {pages, problems} = await readLocalPages(path)
    if (problems.length > 0) {
      this.error(`Nothing was pushed, fix these pages first:\n  ${formatPageProblems(problems)}`)
    }

    const selected = args.slug === undefined ? pages : pages.filter((page) => page.slug === args.slug)
    if (args.slug !== undefined && selected.length === 0) {
      this.error(`No page "${args.slug}" in ${path} (expected ${args.slug}.html).`)
    }

    this.log(`Found ${pluralize(selected.length, 'page')} to push`)
    this.warnEnvironmentUrls(selected.map((page) => ({id: `pages/${page.slug}`, value: page.html})))
    const base = getResourceStateProvider('page')
    const slugs = selected.map((page) => page.slug)
    const provider: ResourceStateProvider = {...base, remote: async (wp, onWarn, dir) => this.readSite(slugs, async (ids) => base.remote(wp, onWarn, dir, ids))}
    const beforeState = await this.captureBeforePushState(provider, path, args.slug === undefined ? undefined : (id) => id === args.slug)
    this.beforeState = beforeState
    if (this.dryRun) this.announceTakeovers(selected)
    const rewrites = this.dryRun && (await this.previewFrontPage(selected))

    const pushed: string[] = []
    // A single page pushed by slug compares nothing else.
    const leftOnSite = args.slug === undefined ? {noun: 'page', plural: 'pages', rm: 'page'} : undefined
    await this.applyPush({beforeState, dir: path, failed: (count) => `${pluralize(count, 'page')} failed to push.`, leftOnSite, provider}, async () => {
      // Asked before the first write.
      const refused = await this.refusedTakeovers(selected)
      pushed.push(
        ...(await this.writePlanned({
          // `home` is always written, first: its PUT also restores the front-page setting, which the page comparison does not see.
          alwaysWrite: (page) => page.slug === 'home',
          id: (page) => page.slug,
          items: [...selected.filter((page) => page.slug === 'home'), ...selected.filter((page) => page.slug !== 'home')],
          label: (page) => page.slug,
          plural: 'pages',
          refused,
          write: async (page, task) => this.pushPage(page, task),
        })),
      )
    })

    if (this.dryRun) return {changes: this.previewChanges, pushed, status: 'dry-run', ...(rewrites && {rewrites})}

    this.log(this.inSync ? 'All pages already up to date.' : 'All pages pushed.')
    return {pushed, status: 'success'}
  }

  // Names each takeover and what it changes, before any write (rule 6).
  private announceTakeovers(pages: Page[]): void {
    const taken = pages.flatMap((page) => {
      const site = this.takeovers.get(page.slug)
      return site ? [describeTakeover(site, page)] : []
    })
    if (taken.length === 0) return
    this.warn(
      `${this.dryRun ? '[dry-run] ' : ''}Already on ${this.siteConfig.url} but not created by Loopress: ${taken.join('; ')}. ` +
        'Taking a page over keeps its URL and ID, and shows your file instead of its current content. `lps page rollback` gives it back as it was.' +
        (this.overwrite ? '' : ' Pass --overwrite to take over.'),
    )
  }

  // The site's side of a page left as it was is no part of this push: out of the rollback snapshot,
  // or a later edit of it in wp-admin would stop the rollback of the others.
  private leaveUnmanaged(slug: string): void {
    if (this.takeovers.delete(slug)) this.beforeState?.delete(slug)
  }

  // A push always writes `home`, which restores the front-page setting: an unchanged file can
  // still change the site, and the comparison does not see it.
  private async previewFrontPage(pages: Page[]): Promise<boolean> {
    const home = pages.find((page) => page.slug === 'home')
    if (!home || this.previewChanges.every((change) => !(change.id === 'home' && change.status === 'unchanged'))) return false

    const {references} = await this.wp.get<{references: string[]}>(`${PAGES_ENDPOINT}/home`)
    const isFrontPage = references.some((reference) => reference.startsWith('it is the site front page'))
    const wanted = home.status === 'publish'
    if (isFrontPage === wanted) return false

    this.log(`[dry-run] Would ${wanted ? 'make home the site front page' : 'put the latest posts back on the front page'} (Settings > Reading)`)
    return true
  }

  private async pushPage(page: Page, task?: {output: string}): Promise<boolean> {
    if (this.dryRun) {
      this.wouldPush(`${page.slug} (${page.status})`, task)
      return true
    }

    // Always conditional for a takeover, --overwrite included: the page is given back from the
    // snapshot, so only the page the snapshot holds may be replaced.
    const takeover = this.takeovers.get(page.slug)
    const expectedRevision = takeover?.revision ?? (this.overwrite ? undefined : this.revisions?.get(page.slug))
    try {
      const result = await this.wp.put<PushedPage>(PAGES_ENDPOINT, {...page, ...(takeover && {adopt: true}), ...(expectedRevision !== undefined && {expectedRevision})})
      if (task) task.output = `Pushed: ${page.slug} (${result.status}) ${result.link}${frontPageNote(result)}`
      return true
    } catch (error) {
      // Refused before any write.
      if (isClientError(error)) this.leaveUnmanaged(page.slug)
      const reason = this.refusalReason(error, page.slug)
      const reported = reason === undefined ? error : new ChangedDuringPushError(reason, {cause: error})
      this.reportTaskFailure(`Failed to push ${page.slug}: ${errorMessage(reported)}`, reported, task)
    }
  }

  // The managed pages, and those at the slugs to write that Loopress does not manage. The read after
  // the writes only looks for the pages taken over.
  private async readSite(slugs: string[], read: (ids: string[]) => Promise<ResourceState>): Promise<ResourceState> {
    if (this.revisions !== undefined) return read(this.takeovers.keys().toArray())

    const state = await read(slugs)
    const site = lastPageRead(this.wp)
    this.takeoversUnsupported = site?.unmanaged === undefined
    this.takeovers = new Map(site?.unmanaged?.map((page) => [page.slug, page]))
    this.revisions = new Map(slugs.filter((slug) => !state.has(slug)).map((slug) => [slug, '']))
    for (const {revision, slug} of site?.managed ?? []) if (revision !== undefined) this.revisions.set(slug, revision)
    return state
  }

  // Why the site refused a page that is not the one this push read, undefined for any other error.
  private refusalReason(error: unknown, slug: string): string | undefined {
    if (isConflictCode(error, 'loopress_page_not_managed')) {
      return this.takeoversUnsupported
        ? `${slug} already exists on ${this.siteConfig.url}, not created by Loopress, and its Loopress plugin is too old to give a page back after a takeover. Update the plugin, then push again.`
        : `${slug} exists on ${this.siteConfig.url}, not created by Loopress, and this push could not read it first, so a rollback could not give it back. Push again.`
    }

    if (!isStaleRevision(error)) return undefined
    return `page "${slug}" changed on ${this.siteConfig.url} while this push ran, so it was not written. Review with \`lps diff --only page\`, then push again.`
  }

  // One prompt for every page to take over. Declined, or without a terminal to ask in, they are
  // refused: CI must opt in with --overwrite.
  private async refusedTakeovers(pages: Page[]): Promise<PushRefusal[]> {
    if (this.dryRun || this.takeovers.size === 0) return []
    this.announceTakeovers(pages)
    const slugs = this.takeovers.keys().toArray()
    if (this.overwrite || (isInteractive() && (await confirm({default: false, message: `Take over ${pluralize(slugs.length, 'page')}?`})))) return []

    for (const slug of slugs) this.leaveUnmanaged(slug)
    return slugs.map((id) => ({flag: '--overwrite', id, reason: 'already exists on the site, not created by Loopress'}))
  }
}
