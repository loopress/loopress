import {Args} from '@oclif/core'
import {readFile} from 'node:fs/promises'
import {join, relative} from 'node:path'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {isApplicative404} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {getResourceStateProvider} from '../../core/resource-state.js'
import {BLOCK_SLUG, BLOCKS_ENDPOINT} from '../../resources/block/format.js'

type RmResult = {
  references: string[]
  removed: boolean
  slug: string
  status: 'aborted' | 'dry-run' | 'success'
}

export default class Rm extends LoopressCommand {
  static override aliases = ['block:remove']
  static override args = {
    slug: Args.string({description: 'The block to remove, its blocks/ folder name (e.g. "hero")', required: true}),
  }

  static override description =
    'Remove a dynamic block from WordPress. A <!-- wp:loopress/<slug> /--> left in a page or template renders nothing until it is pushed again. Local files are left untouched.'

  static override enableJsonFlag = true
  static override examples = ['$ lps block rm hero', '$ lps block rm hero --yes']
  static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.yesFlag}

  async run(): Promise<RmResult> {
    const {args} = await this.parse(Rm)
    const {slug} = args
    const {url} = this.siteConfig

    if (!BLOCK_SLUG.test(slug)) this.error(`Invalid block slug "${slug}": lowercase letters, digits and hyphens, starting with a letter.`)

    const references = await this.localReferences(slug)
    if (references.length > 0) {
      this.warn(`loopress/${slug} is still used in ${references.join(', ')}: it will render nothing there.`)
    }

    const {status} = await this.applyRm({
      dryRun: `[dry-run] Would remove loopress/${slug} from ${url}`,
      provider: getResourceStateProvider('block'),
      question: `Remove loopress/${slug} from ${url}?`,
      refusal: `Removing loopress/${slug} needs confirmation. Re-run with --yes.`,
      removed: `Removed loopress/${slug} from ${url}`,
      remove: async () => {
        try {
          await this.wp.delete(`${BLOCKS_ENDPOINT}?slug=${encodeURIComponent(slug)}`)
        } catch (error) {
          if (isApplicative404(error, `Unknown block "${slug}"`)) this.error(`loopress/${slug} is not on ${url}.`)
          throw error
        }

        return true
      },
    })

    return {references, removed: status === 'success', slug, status}
  }

  private async filesPlacing(dir: string, marker: RegExp): Promise<string[]> {
    const html = (await readdirTolerant(dir, {recursive: true, withFileTypes: true}))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
      .map((entry) => join(entry.parentPath, entry.name))
    const placing = await Promise.all(html.map(async (file) => marker.test(await readFile(file, 'utf8'))))
    return html.filter((_, index) => placing[index]).map((file) => relative(process.cwd(), file))
  }

  // The project's own files still placing the block: pages, templates, parts and patterns.
  private async localReferences(slug: string): Promise<string[]> {
    const marker = new RegExp(String.raw`<!--\s*wp:loopress/${slug}[\s/]`, 'u')
    const kinds = ['page', 'template', 'part', 'pattern'] as const
    const found = await Promise.all(kinds.map((kind) => this.filesPlacing(resolveResourceDir(kind, this.localConfig), marker)))
    return found.flat()
  }
}
