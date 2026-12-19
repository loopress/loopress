import {Args} from '@oclif/core'
import {Buffer} from 'node:buffer'

import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {LoopressCommand} from '../../core/base.js'
import {assertSafeBlock, BLOCKS_ENDPOINT, readLocalBlocks, type RemoteBlock} from '../../resources/block/format.js'
import {errorMessage} from '../../utils/narrow.js'
import {pluralize} from '../../utils/pluralize.js'

type PullResult = {
  orphans: string[]
  pulled: string[]
  status: 'dry-run' | 'success'
}

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to blocks directory (overrides project config)'}),
  }

  static override description = 'Pull the dynamic blocks Loopress registers on WordPress into blocks/<slug>/ folders'
  static override enableJsonFlag = true
  static override examples = ['$ lps block pull']
  static override flags = {...LoopressCommand.dryRunFlag, ...LoopressCommand.overwriteFlag, ...LoopressCommand.yesFlag}

  async run(): Promise<PullResult> {
    const {args} = await this.parse(Pull)
    const path = resolveResourceDir('block', this.localConfig, args.path)

    this.log(`Pulling dynamic blocks from ${this.siteConfig.url}`)
    this.log(`Blocks path: ${path}`)

    const remote = await this.wp.get<RemoteBlock[]>(BLOCKS_ENDPOINT)
    // All of them before the plan, so a bad entry never writes or removes anything.
    try {
      for (const block of remote) assertSafeBlock(block)
    } catch (error) {
      this.error(errorMessage(error))
    }

    const remoteSlugs = new Set(remote.map((block) => block.slug))
    const pulled = remote.map((block) => block.slug)
    // Every local block is an orphan candidate, a folder: only one the site had at the last pull
    // or push from here is removed.
    const keyed = (await readLocalBlocks(path)).blocks.map(({slug}) => ({file: slug, key: slug}))
    // Each block replaced as a whole, like on the site: a file dropped there is dropped here too.
    const plan = await this.pullFiles(path, {
      files: this.dryRun ? undefined : remote.flatMap((block) => Object.entries(block.files).map(([name, content]) => ({content: Buffer.from(content), path: `${block.slug}/${name}`}))),
      noun: 'local block',
      orphans: {keep: remoteSlugs, keyed, resource: 'block'},
      replace: pulled,
    })
    const {orphans} = plan

    if (this.dryRun) {
      this.log(`[dry-run] Would pull ${pluralize(remote.length, 'block')} to ${path}`)
      if (orphans.length > 0) this.log(`[dry-run] Would remove ${pluralize(orphans.length, 'local block')} no longer on WordPress: ${orphans.join(', ')}`)
      return {orphans, pulled, status: 'dry-run'}
    }

    const removed = await this.removeOrphanedFiles(path, orphans, 'no longer on WordPress', 'local block')
    // The baseline of the next push's outside-edits guard, and of the next pull's orphans: what
    // this pull brought in, and the orphans it kept.
    this.recordPulledKeys('block', plan.seenKeys, removed ? undefined : plan.orphanKeys)
    await this.commitLastSeen(path)
    this.log(`Pulled ${pluralize(remote.length, 'block')} to ${path}`)
    return {orphans, pulled, status: 'success'}
  }
}
