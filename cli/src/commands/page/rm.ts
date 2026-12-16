import {confirm} from '@inquirer/prompts'
import {Args} from '@oclif/core'
import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import {LoopressCommand} from '../../lib/base.js'
import {guardProductionPush} from '../../lib/guard-production-push.js'
import {isInteractive} from '../../lib/interactive.js'
import {getResourceStateProvider} from '../../lib/resource-state.js'
import {isApplicative404} from '../../lib/wp-client.js'
import {PAGE_SLUG_PATTERN, PAGES_ENDPOINT, type RemotePage} from '../../utils/page-format.js'
import {resolveResourceDir} from '../../utils/resource-dirs.js'

type RmResult = {removed: boolean; slug: string; status: 'aborted' | 'dry-run' | 'success'}

// What GET loopress/v1/pages/<slug> adds: what still points at the page.
type PageWithReferences = RemotePage & {references: string[]}

const KEPT_NOTE = 'The page goes to the WordPress trash, so its ID, menu items and SEO data come back with the rollback.'

export default class Rm extends LoopressCommand {
  static override aliases = ['page:remove']
  static override args = {
    slug: Args.string({description: 'The page slug, its pages/ file name without .html', required: true}),
  }

  static override description =
    'Remove a static page: move it to the WordPress trash (never a permanent delete) and delete its local file, after saving a snapshot that `lps page rollback` restores.'

  static override enableJsonFlag = true
  static override examples = ['$ lps page rm legal-notice', '$ lps page remove legal-notice --yes']
  static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.yesFlag}

  async run(): Promise<RmResult> {
    const {url} = this.siteConfig
    const {
      args: {slug},
    } = await this.parse(Rm)

    if (!PAGE_SLUG_PATTERN.test(slug)) this.error(`"${slug}" is not a page slug (lowercase letters and digits separated by single hyphens).`)

    const page = await this.readPage(slug)
    this.log(`Page ${slug}: "${page.title}" (${page.status}) ${page.link}`)
    for (const reference of page.references) this.warn(`${slug}: ${reference}. It stops working once the page is removed.`)

    if (this.dryRun) {
      this.log(`[dry-run] Would remove page ${slug} from ${url}`)
      return {removed: false, slug, status: 'dry-run'}
    }

    await guardProductionPush({
      dryRun: this.dryRun,
      error: (message) => this.error(message),
      siteConfig: this.siteConfig,
      verb: 'Remove from',
      yes: this.yes,
    })

    if (!this.yes) {
      if (!isInteractive()) this.error(`Removing page ${slug} needs confirmation. Re-run with --yes.`)

      if (!(await confirm({default: false, message: `Remove page ${slug} from ${url}? ${KEPT_NOTE}`}))) {
        this.log('Aborted.')
        return {removed: false, slug, status: 'aborted'}
      }
    }

    const dir = resolveResourceDir('page', this.localConfig)
    await this.removeWithSnapshot({
      provider: getResourceStateProvider('page'),
      removed: `Removed page ${slug} from ${url}. ${KEPT_NOTE}`,
      remove: async () => {
        await this.wp.delete(`${PAGES_ENDPOINT}/${slug}`)
        // Only once the site has trashed it: a failed call keeps the file, so a retry still has it.
        // The page is trashed by now: a local failure must not cost the rollback snapshot.
        try {
          await rm(join(dir, `${slug}.html`), {force: true})
        } catch (error) {
          this.warn(`Page ${slug} is removed from the site, but ${slug}.html could not be deleted: ${error instanceof Error ? error.message : String(error)}`)
        }

        return true
      },
    })

    return {removed: true, slug, status: 'success'}
  }

  private async readPage(slug: string): Promise<PageWithReferences> {
    try {
      return await this.wp.get<PageWithReferences>(`${PAGES_ENDPOINT}/${slug}`)
    } catch (error) {
      if (isApplicative404(error, 'Page not found')) this.error(`Page ${slug} is not managed by Loopress on ${this.siteConfig.url}.`)
      throw error
    }
  }
}
