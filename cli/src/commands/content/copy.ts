import {confirm} from '@inquirer/prompts'
import {Args, Flags} from '@oclif/core'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import pMap from 'p-map'

import type {InstalledPlugin, WpNativePlugin} from '../../types/plugin.js'

import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isInteractive} from '../../adapters/prompts/interactive.js'
import {activateTheme, getCapabilities, type SiteCapabilities} from '../../adapters/wordpress/capabilities.js'
import {isLocalEnvironment, WpClient} from '../../adapters/wordpress/wp-client.js'
import {configManager} from '../../config/project-config.manager.js'
import {LoopressCommand} from '../../core/base.js'
import {blockerLines, refusalMessage, siteSteps} from '../../core/push-site-steps.js'
import {parseInstalledPlugins} from '../../resources/dependencies/plugins.js'
import {OPTION} from '../../resources/option/descriptor.js'
import {optionFileName} from '../../resources/option/format.js'
import {CHILD_THEME_SUFFIX, type WpThemeSupportInfo} from '../../resources/theme-style/format.js'
import {pluralize} from '../../utils/pluralize.js'

// logo and icon: attachment IDs, 0 for none, absent from a plugin older than the logo copy.
type ContentInfo = {home: string; icon?: number; logo?: number; uploadsUrl: string}

type ContentPage = Record<string, unknown> & {next: null | number}

type ContentCopyResult = {from: string; posts: number; status: 'copied' | 'dry-run'; terms: number}

// What the theme and plugin alignment needs from both sites, read before the local reset.
type Alignment = {
  here: SiteCapabilities['theme']
  installedThemes: Set<string>
  localPlugins: InstalledPlugin[]
  sourcePlugins: InstalledPlugin[]
  there: SiteCapabilities['theme']
}

const BATCH_SIZE = 100

// The site behind a home URL, whatever the scheme, the host's case or a trailing slash.
function siteKey(home: string): string {
  let url: URL
  try {
    url = new URL(home)
  } catch {
    return home
  }

  let path = url.pathname
  while (path.endsWith('/')) path = path.slice(0, -1)
  return `${url.host}${path}`.toLowerCase()
}

// Two environments reaching one WordPress (a proxy, http and https) answer the same home.
function sameSite(a: string, b: string): boolean {
  return siteKey(a) === siteKey(b)
}

// One page of the source's terms or posts, as the local site takes it, and its row count.
type SourcePage = {count: number; rows: Record<string, unknown>}

// Code goes up, content comes down: the content of <from> replaces the local environment's, IDs
// unchanged, never the reverse and never into the repo. Not a `pull`: nothing is written to
// local files. The target is always "local", so there is no --env (this.wp is the local site),
// <from> names the source environment. Terms go first, so the post batches can attach
// their term relationships. The plugin refuses the import on any site whose environment type is
// not "local", whatever this command is pointed at.
export default class Copy extends LoopressCommand {
  static override args = {
    from: Args.string({description: 'Environment to copy the content from', required: true}),
  }

  // Hidden, not removed: the type of LoopressCommand.baseFlags requires it. Any value other than
  // "local" is refused in run().
  static override baseFlags = {
    env: Flags.string({hidden: true}),
  }

  static override description =
    'Replace local content (posts, pages, terms) with the content of <from>, then push the project'

  static override enableJsonFlag = true
  static override examples = ['$ lps content copy production', '$ lps content copy staging --dry-run', '$ lps content copy production --skip-unsupported']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.skipUnsupportedFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<ContentCopyResult> {
    const {args, flags} = await this.parse(Copy)
    const {from} = args
    if (!isLocalEnvironment(this.siteConfig)) {
      this.error(`Content is only ever copied into an environment of type "local". Run \`lps project config\` to add it if the project has none.`)
    }

    if (isLocalEnvironment(configManager.getProject(this.projectId)?.environments[from])) {
      this.error(`<from> must be an environment that is not of type "local", e.g. \`lps content copy production\`.`)
    }

    await this.assertLocalTypeMatchesSite()

    const source = this.sourceWp(from)
    const [info, localInfo] = await Promise.all([source.get<ContentInfo>('loopress/v1/content'), this.wp.get<ContentInfo>('loopress/v1/content')])
    // The reset would empty the source itself, then copy nothing back from it.
    if (sameSite(info.home, localInfo.home)) {
      this.error(`"${from}" is the same site as "${this.siteConfig.name}" (${info.home}): there is nothing to copy. To point "${from}" at another site, remove it with \`lps project rm\`, then run \`lps project config\` with that site's URL.`)
    }

    if (!this.dryRun) await this.confirmReplace(from)

    // Read before the reset: a failing read must not leave the local site emptied and unpushed.
    const alignment = await this.readAlignment(source, from)
    this.log(`\n→ Reading terms and posts from ${from}...`)
    const termPages = await this.read('terms', source)
    const postPages = await this.read('posts', source)

    // The plugins go first: the push meets the source's active plugins (a snippet push needs its
    // plugin), so the check must see what they provide. Activating touches no content.
    await this.alignPlugins(alignment, from)
    if (!this.dryRun && !flags['skip-unsupported']) await this.refuseUnsupported(alignment)

    if (!this.dryRun) {
      // A tracked site_logo or site_icon is left alone: the push restores it, and a value changed
      // here would stop that push as a change made outside Loopress.
      const tracked = (option: string): boolean => existsSync(join(resolveResourceDir(OPTION.id, this.localConfig), optionFileName(option)))
      await this.wp.post('loopress/v1/content/reset', {
        home: info.home,
        icon: tracked('site_icon') ? undefined : info.icon,
        logo: tracked('site_logo') ? undefined : info.logo,
        uploadsUrl: info.uploadsUrl,
      })
    }

    this.log(`→ Copying terms from ${from}...`)
    const terms = await this.write('terms', termPages)
    this.log(`→ Copying posts from ${from}...`)
    const posts = await this.write('posts', postPages)

    // After the import: activating a child theme creates its inherited Global Styles, which an
    // incoming post with the same ID would delete.
    const pendingChild = await this.alignTheme(alignment, from)

    const summary = `${pluralize(posts, 'post')} and ${pluralize(terms, 'term')}`
    if (this.dryRun) {
      this.log(`\n[dry-run] Would replace the local content with ${summary} from ${from}, then push the project to ${this.siteConfig.name}.`)
      return {from, posts, status: 'dry-run', terms}
    }

    this.log(`\n→ Pushing the project to ${this.siteConfig.name}...`)
    await this.runStep('push', ['--env', this.siteConfig.name, '--yes', ...(flags['skip-unsupported'] ? ['--skip-unsupported'] : [])])
    // The push may have activated it already, through the project's activateChildTheme.
    if (pendingChild && (await activateTheme(this.wp, pendingChild)).changed) this.log(`Activated ${pendingChild}, like on ${from}.`)

    this.log(`\nCopied ${summary} from ${from}.`)
    return {from, posts, status: 'copied', terms}
  }

  // Overridable seam for tests, like `wpClient` on LoopressCommand.
  protected sourceWp(from: string): WpClient {
    const project = configManager.getProject(this.projectId)
    const env = project?.environments[from]
    if (!env) {
      this.error(`Environment "${from}" not found. Available: ${Object.keys(project?.environments ?? {}).join(', ')}`)
    }

    if (!env.appPassword) this.error(`No credentials configured for ${env.url}. Run \`lps project config\` to add them.`)

    return new WpClient(env.url, env.appPassword, env)
  }

  // Activates locally the plugins active on <from> but inactive here. Never installs: a plugin
  // missing here is reported, composer.json is where it gets declared.
  private async alignPlugins({localPlugins, sourcePlugins}: Alignment, from: string): Promise<void> {
    const local = new Map(localPlugins.map((plugin) => [plugin.slug, plugin]))
    const activeThere = sourcePlugins.filter((plugin) => plugin.active)

    const missing = activeThere.filter((plugin) => !local.has(plugin.slug)).map((plugin) => plugin.slug)
    if (missing.length > 0) this.warn(`Active on ${from} but not installed locally: ${missing.join(', ')}. Declare them in composer.json.`)

    const toActivate = activeThere.flatMap((plugin) => {
      const here = local.get(plugin.slug)
      return here && !here.active ? [here] : []
    })
    await pMap(toActivate, async (plugin) => {
      if (this.dryRun) {
        this.log(`[dry-run] Would activate ${plugin.slug}, active on ${from}.`)
        return
      }

      await this.wp.put(`wp/v2/plugins/${plugin.file}`, {status: 'active'})
      this.log(`Activated ${plugin.slug}, like on ${from}.`)
    }, {concurrency: 1})
  }

  // Activates locally the theme active on <from>. When that is the Loopress child, not written
  // here yet, its parent is activated now and the child returned, to activate once the push has
  // written it.
  private async alignTheme(alignment: Alignment, from: string): Promise<string | undefined> {
    const {here, there} = alignment
    if (here.active === there.active) return undefined

    const now = this.themeToActivate(alignment)
    if (!now) {
      this.warn(`${there.active} is active on ${from} but not installed locally, the local site keeps ${here.active}.`)
      return undefined
    }

    const later = now === there.active ? undefined : there.active
    if (this.dryRun) {
      this.log(`[dry-run] Would activate ${later ?? now} instead of ${here.active}, like on ${from}.`)
      return undefined
    }

    if (now !== here.active) {
      await activateTheme(this.wp, now)
      this.log(`Activated ${now}, like on ${from}.`)
    }

    return later
  }

  private async confirmReplace(from: string): Promise<void> {
    if (this.yes) return

    const message = `This deletes the posts, pages and terms of the "${this.siteConfig.name}" site and replaces them with ${from}'s.`
    if (!isInteractive()) this.error(`${message} Pass --yes to confirm.`)

    const isProceed = await confirm({default: true, message: `${message} Continue?`})
    if (!isProceed) this.error('Aborted.')
  }

  // Every page of the source, read before the reset: a source failing halfway (network, timeout)
  // must leave the local site whole. A page without its list stops here, not counted as 0.
  private async read(kind: 'posts' | 'terms', source: WpClient): Promise<SourcePage[]> {
    const pages: SourcePage[] = []
    let after: null | number = 0
    while (after !== null) {
      // eslint-disable-next-line no-await-in-loop -- each page names the next one
      const page: ContentPage = await source.get<ContentPage>(`loopress/v1/content/${kind}?after=${after}&limit=${BATCH_SIZE}`)
      const {next, ...rows} = page
      const batch = rows[kind]
      if (!Array.isArray(batch)) this.error(`${kind} page after ${after} from the source has no "${kind}" list.`)
      pages.push({count: batch.length, rows})
      after = next
    }

    return pages
  }

  // Everything alignPlugins and alignTheme read. The local theme list only matters when the
  // active themes differ.
  private async readAlignment(source: WpClient, from: string): Promise<Alignment> {
    const [sourcePlugins, localPlugins, {theme: there}, {theme: here}] = await Promise.all([
      source.get<WpNativePlugin[]>('wp/v2/plugins').then(parseInstalledPlugins),
      this.wp.get<WpNativePlugin[]>('wp/v2/plugins').then(parseInstalledPlugins),
      getCapabilities(source, from),
      this.capabilities(),
    ])
    const installedThemes =
      here.active === there.active ? new Set<string>() : new Set((await this.wp.get<WpThemeSupportInfo[]>('wp/v2/themes')).map((theme) => theme.stylesheet))
    return {here, installedThemes, localPlugins, sourcePlugins, there}
  }

  // The push would refuse this project, and it runs after the reset: stop while the local site
  // is still untouched, with the push's own message. The push meets the theme alignTheme activates.
  private async refuseUnsupported(alignment: Alignment): Promise<void> {
    const local = await getCapabilities(this.wp, this.siteConfig.name, true)
    const active = this.themeToActivate(alignment)
    const capabilities = active ? {...local, theme: {...local.theme, active, isBlock: alignment.there.isBlock}} : local
    const hasComposerJson = existsSync(join(process.cwd(), this.rootDir, 'composer.json'))
    const steps = siteSteps({capabilities, config: this.localConfig, dryRun: false, hasComposerJson, pluginPushSelected: true, skips: new Map()})
    const blockers = blockerLines(steps, this.siteConfig.name, Object.keys(this.localConfig.plugins ?? {}))
    if (blockers.length > 0) this.error(refusalMessage(blockers))
  }

  // The theme alignTheme activates before the push, undefined when the local one stays.
  private themeToActivate({here, installedThemes: installed, there}: Alignment): string | undefined {
    if (here.active === there.active) return undefined
    if (installed.has(there.active)) return there.active
    const isChild = there.active === `${there.template}${CHILD_THEME_SUFFIX}`
    return isChild && installed.has(there.template) ? there.template : undefined
  }

  // Each page posted to the local site as read, in order. Returns how many rows they hold.
  private async write(kind: 'posts' | 'terms', pages: SourcePage[]): Promise<number> {
    await pMap(pages, async ({rows}) => {
      if (!this.dryRun) await this.wp.post(`loopress/v1/content/${kind}`, rows)
    }, {concurrency: 1})
    return pages.reduce((total, {count}) => total + count, 0)
  }
}
