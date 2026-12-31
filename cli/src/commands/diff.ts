import {existsSync} from 'node:fs'
import {resolve} from 'node:path'
import pMap from 'p-map'

import {projectHasChildThemeFiles, projectUses, resolveResourceDir} from '../adapters/files/resource-dirs.js'
import {getCapabilities, integrationFix, type MissingIntegration, missingIntegration, missingModule, type SiteCapabilities} from '../adapters/wordpress/capabilities.js'
import {SITE_REQUEST_CONCURRENCY, type WpClient} from '../adapters/wordpress/wp-client.js'
import {DiffCommand, type DiffJson, type DiffSides, type DiffTarget, excludedFileFor} from '../core/diff-command.js'
import {seenKeys} from '../core/left-on-site.js'
import {parseSelectionFlag, RESOURCE_IDS, selectionFlags, selectResources} from '../core/resource-selection.js'
import {getResourceStateProvider, RESOURCE_STATE_PROVIDERS, type ResourceStateProvider} from '../core/resource-state.js'
import {globalStylesFiles} from '../resources/theme-style/format.js'

// Everything `lps diff` can compare, in report order: the push order, RESOURCE_IDS. Composer isn't
// a directory-backed provider (see resource-state.ts), nor is the theme CSS, bundled from two
// directories: both are named here explicitly.
const COMPARABLE: ReadonlySet<string> = new Set([...RESOURCE_STATE_PROVIDERS.map((provider) => provider.resource), 'composer', 'css'])
const RESOURCES = RESOURCE_IDS.filter((id) => COMPARABLE.has(id))

// Their site list holds only what Loopress put there.
const LOOPRESS_ONLY: ReadonlySet<string> = new Set(['app', 'block', 'cpt', 'hook', 'meta', 'page', 'part', 'pattern', 'role', 'route', 'taxonomy', 'template'])
// Their site list holds everything, wherever it comes from.
const SHARED_WITH_SITE: ReadonlySet<string> = new Set(['acf', 'form', 'menu', 'snippet'])

// `used`: known without the provider's directory.
type Item = {composer: true} | {css: true} | {provider: ResourceStateProvider; target: DiffTarget; used?: boolean}

// What this machine never saw on the site is not reported as removed from the project.
function onlyKept(target: DiffTarget, kept: (id: string) => boolean): DiffTarget {
  return {...target, left: async () => new Map([...(await target.left())].filter(([id]) => kept(id)))}
}

export default class Diff extends DiffCommand {
  static override description = 'Compare every local resource with WordPress (exit 1 on drift, 2 on error)'

  static override enableJsonFlag = true

  static override examples = [
    '$ lps diff',
    '$ lps diff --env staging',
    '$ lps diff --env staging --against production',
    '$ lps diff --only snippet --only acf',
    '$ lps diff --skip composer',
  ]

  static override flags = {
    ...DiffCommand.againstFlag,
    ...DiffCommand.skipUnsupportedFlag,
    ...selectionFlags('compare', RESOURCES),
  }

  async run(): Promise<DiffJson> {
    const {flags} = await this.parse(Diff)

    const sides = this.resolveSides(flags.against)
    const selected = new Set(
      selectResources(
        RESOURCES,
        parseSelectionFlag(flags.only, 'only', RESOURCES, (message) => this.error(message)),
        parseSelectionFlag(flags.skip, 'skip', RESOURCES, (message) => this.error(message)),
      ),
    )

    const skipUnsupported = flags['skip-unsupported']
    // One entry per selected resource, in RESOURCES order (pMap keeps it).
    const targets: DiffTarget[] = await pMap(
      RESOURCES.filter((id) => selected.has(id)).flatMap((id): Item[] => {
        if (id === 'composer') return [{composer: true}]
        if (id === 'css') return [{css: true}]
        const provider = getResourceStateProvider(id)
        const targets = [this.providerTarget(provider, sides)]
        // The namespace is the API module's own setting: it is skipped with it.
        if (id === 'route') targets.push(this.namespaceTarget(sides))
        const items: Item[] = targets.map((target) => ({provider, target}))
        // The rest of the folder a child theme push replaces, its CSS alone included.
        if (id === 'template' && (sides.againstWp !== undefined || projectHasChildThemeFiles(this.localConfig))) {
          items.push({provider, target: this.childThemeFilesTarget(sides), used: projectHasChildThemeFiles(this.localConfig)})
        }

        return items
      }),
      async (item) => {
        if ('composer' in item) return this.composerSiteTarget(sides, skipUnsupported)
        if ('css' in item) return this.cssSiteTarget(sides, skipUnsupported)
        const {provider, target} = item
        const lacking = await this.siteMissing((capabilities) => missingIntegration(provider.dirKind, capabilities), sides)
        let used = item.used ?? (await this.projectUses(provider))
        let compared = target
        if (!used && !lacking && !sides.againstWp) {
          const kept = await this.stillOnSite(provider)
          if (kept) {
            used = true
            compared = onlyKept(target, kept)
          }
        }

        return this.withSiteSkip(compared, lacking, used, {againstWp: Boolean(sides.againstWp), skipUnsupported})
      },
      {concurrency: SITE_REQUEST_CONCURRENCY},
    )

    if (skipUnsupported) {
      const declared = Object.keys(this.localConfig.plugins ?? {})
      for (const {unsupported} of targets) {
        if (unsupported) unsupported.fix = integrationFix(unsupported.missing, declared)
      }
    }

    const result = await this.report(targets, sides)
    // Only the environment against its local files is drift; two environments differing is not.
    if (!sides.againstWp) await this.reportDrift(result)
    return result
  }

  private async composerSiteTarget(sides: DiffSides, skipUnsupported: boolean): Promise<DiffTarget> {
    const lacking = await this.siteMissing((capabilities) => missingModule('dependencies', 'Composer files', capabilities), sides)
    const used = existsSync(resolve(process.cwd(), this.rootDir, 'composer.json'))
    return this.withSiteSkip(this.composerTarget(sides), lacking, used, {againstWp: Boolean(sides.againstWp), skipUnsupported})
  }

  // Compared as soon as the project has any child theme file: a push of the templates alone removes
  // the CSS the site still has.
  private async cssSiteTarget(sides: DiffSides, skipUnsupported: boolean): Promise<DiffTarget> {
    const lacking = await this.siteMissing((capabilities) => missingIntegration('css', capabilities), sides)
    return this.withSiteSkip(this.cssTarget(sides), lacking, projectHasChildThemeFiles(this.localConfig), {againstWp: Boolean(sides.againstWp), skipUnsupported})
  }

  // Tells apart a resource the project doesn't use from one it does, for the ones a site can lack:
  // a plugin-backed resource without its directory, Global Styles without a tracked file.
  private async projectUses(provider: ResourceStateProvider): Promise<boolean> {
    if (provider.dirKind === 'theme-style') {
      return (await globalStylesFiles(resolveResourceDir('theme-style', this.localConfig))).length > 0
    }

    return projectUses(provider.dirKind, this.localConfig)
  }

  // Either side can't hold the resource. Capabilities that can't be read (site down, plugin too
  // old) skip nothing: the comparison then reports the failure itself, as inconclusive.
  private async siteMissing(
    missing: (capabilities: SiteCapabilities) => MissingIntegration | undefined,
    sides: DiffSides,
  ): Promise<undefined | {missing: MissingIntegration; site: string}> {
    try {
      // Inside the try: `this.wp` errors out without credentials, the comparison reports that.
      const sites: Array<[WpClient, string]> = [[this.wp, sides.leftLabel]]
      if (sides.againstWp) sites.push([sides.againstWp, sides.rightLabel])
      const all = await Promise.all(sites.map(async ([wp, site]) => ({capabilities: await getCapabilities(wp, site), site})))
      for (const {capabilities, site} of all) {
        const found = missing(capabilities)
        if (found) return {missing: found, site}
      }

      return undefined
    } catch {
      return undefined
    }
  }

  // A resource whose last file was deleted: the site still runs what Loopress put there. Where the
  // site's list also holds what Loopress never managed, only what this machine saw counts. Returns
  // which site ids to compare, or nothing when there is none.
  private async stillOnSite(provider: ResourceStateProvider): Promise<((id: string) => boolean) | undefined> {
    const {resource} = provider
    const shared = SHARED_WITH_SITE.has(resource)
    if (!shared && !LOOPRESS_ONLY.has(resource)) return undefined
    const seen = shared ? await seenKeys(this.rootDir, resource, this.siteConfig.name) : undefined
    if (seen?.size === 0) return undefined
    const kept = (id: string): boolean => seen?.has(provider.lastSeenKey?.(id) ?? id) ?? true
    try {
      const dir = resolveResourceDir(provider.dirKind, this.localConfig)
      const remote = await provider.remote(this.wp, () => {/* the comparison warns */}, dir)
      return remote.keys().some((id) => !excludedFileFor(dir, id, provider) && kept(id)) ? kept : undefined
    } catch {
      return undefined
    }
  }

  // A resource the site can't hold is skipped when the project doesn't use it, and also when it
  // does with --skip-unsupported, which then reports why instead of "not configured".
  private withSiteSkip(
    target: DiffTarget,
    lacking: undefined | {missing: MissingIntegration; site: string},
    used: boolean,
    {againstWp, skipUnsupported}: {againstWp: boolean; skipUnsupported: boolean},
  ): DiffTarget {
    // Unused by the project: `lps push` skips it as not configured, so what the site holds is not drift.
    // Two environments compared with each other don't involve the project's files.
    if (!used && !againstWp) return {...target, skip: true}
    if (!lacking) return target
    if (!used) return {...target, skip: true}
    const unsupported = {missing: lacking.missing, reason: `${lacking.missing.reason} on ${lacking.site}`}
    // A classic theme has no Global Styles: `lps push` skips them, so the comparison does too, with the reason.
    if (target.resource === 'theme-style') return {...target, skip: true, unsupported}
    if (!skipUnsupported) {
      return {...target, unsupportedError: `Not supported by ${lacking.site}: ${lacking.missing.reason}. Pass --skip-unsupported to leave it out of the comparison.`}
    }

    return {...target, skip: true, unsupported}
  }
}
