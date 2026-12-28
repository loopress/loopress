import {confirm} from '@inquirer/prompts'
import {Args} from '@oclif/core'

import {formatPageProblems} from '../../adapters/files/html-files.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isInteractive} from '../../adapters/prompts/interactive.js'
import {isConflictCode} from '../../adapters/wordpress/wp-client.js'
import {type PushChange, PushCommand} from '../../core/push-command.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {frontPageNote, type Page, PAGES_ENDPOINT, type PushedPage, readLocalPages} from '../../resources/page/format.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

type PushResult = {
  changes?: PushChange[]
  pushed: string[]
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

  // Pages the site refused because a same-slug page exists there that Loopress didn't create.
  private readonly unmanaged: Page[] = []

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
    const provider = getResourceStateProvider('page')
    const beforeState = await this.captureBeforePushState(provider, path, args.slug === undefined ? undefined : (id) => id === args.slug)

    const pushed: string[] = []
    // A single page pushed by slug compares nothing else.
    const leftOnSite = args.slug === undefined ? {noun: 'page', plural: 'pages', rm: 'page'} : undefined
    await this.applyPush({beforeState, dir: path, failed: (count) => `${pluralize(count, 'page')} failed to push.`, leftOnSite, provider}, async () => {
      pushed.push(
        ...(await this.writePlanned({
          // `home` is always written, first: its PUT also restores the front-page setting, which the page comparison does not see.
          alwaysWrite: (page) => page.slug === 'home',
          id: (page) => page.slug,
          items: [...selected.filter((page) => page.slug === 'home'), ...selected.filter((page) => page.slug !== 'home')],
          label: (page) => page.slug,
          plural: 'pages',
          write: async (page, task) => this.pushPage(page, task),
        })),
      )
      await this.adoptUnmanaged(pushed)
    })

    if (this.dryRun) return {changes: this.previewChanges, pushed, status: 'dry-run'}

    this.log(this.inSync ? 'All pages already up to date.' : 'All pages pushed.')
    return {pushed, status: 'success'}
  }

  // A step of the apply: the site only tells which pages exist there without Loopress when the
  // first pass writes them. One prompt for every page it set aside, then a second pass that takes
  // them over. Declined, or without a terminal to ask in, they are refused: CI must opt in with
  // --overwrite.
  private async adoptUnmanaged(pushed: string[]): Promise<void> {
    if (this.unmanaged.length === 0) return

    const slugs = this.unmanaged.map((page) => page.slug)
    this.warn(
      `Already on ${this.siteConfig.url} but not created by Loopress: ${slugs.join(', ')}. ` +
        'Taking them over keeps their URL and ID, and shows your file instead of their current content (saved as a WordPress revision first). ' +
        'Pass --overwrite to take them over.',
    )

    if (!isInteractive() || !(await confirm({default: false, message: `Take over ${pluralize(slugs.length, 'page')}?`}))) {
      this.refuseInApply(slugs)
      return
    }

    pushed.push(
      ...(await this.writePlanned({
        alwaysWrite: () => true,
        id: (page) => page.slug,
        items: this.unmanaged,
        label: (page) => page.slug,
        write: async (page, task) => this.pushPage(page, task, true),
      })),
    )
  }

  // Resolves false when the page was set aside for adoptUnmanaged instead of pushed.
  private async pushPage(page: Page, task?: {output: string; skip?: (message: string) => void}, adopt = this.overwrite): Promise<boolean> {
    if (this.dryRun) {
      this.wouldPush(`${page.slug} (${page.status})`, task)
      return true
    }

    try {
      const result = await this.wp.put<PushedPage>(PAGES_ENDPOINT, adopt ? {...page, adopt} : page)
      if (task) task.output = `Pushed: ${page.slug} (${result.status}) ${result.link}${frontPageNote(result)}`
      return true
    } catch (error) {
      if (!adopt && isConflictCode(error, 'loopress_page_not_managed')) {
        this.unmanaged.push(page)
        // skip(): Listr's own "skipped" mark, not the green check of a page that was pushed.
        task?.skip?.(`${page.slug} already exists on the site, not created by Loopress`)
        return false
      }

      this.reportTaskFailure(`Failed to push ${page.slug}: ${errorMessage(error)}`, error, task)
    }
  }
}
