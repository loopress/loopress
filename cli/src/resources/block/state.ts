import type {ResourceStateProvider} from '../../ports/resource-state-provider.js'

import {blockFilesToPush, BLOCKS_ENDPOINT, excludedBlockFiles, formatBlockProblems, readLocalBlocks, type RemoteBlock} from './format.js'

// Keyed by slug, compared on the whole folder (file name => text). A local problem fails the
// resource, the same stance as pages: pushing would stop on it anyway.
export const blockStateProvider: ResourceStateProvider = {
  dirKind: 'block',
  // A block is a folder: only the bare `blocks/<slug>` path names a site-only block.
  fileExtension: '',
  // A file the environment excludes inside a block folder keeps the site's copy, as the push
  // sends it back: without `wp`, that file is just left out.
  async local(dir, _onWarn, wp) {
    const {blocks, problems} = await readLocalBlocks(dir)
    if (problems.length > 0) throw new Error(formatBlockProblems(problems))
    const withExcluded = wp !== undefined && blocks.some((block) => excludedBlockFiles(dir, block.slug).length > 0)
    const site = withExcluded ? new Map((await wp.get<RemoteBlock[]>(BLOCKS_ENDPOINT)).map((block) => [block.slug, block.files])) : undefined
    return new Map(blocks.map((block) => [block.slug, site ? blockFilesToPush(dir, block, site.get(block.slug)) : block.files]))
  },
  async remote(wp) {
    const blocks = await wp.get<RemoteBlock[]>(BLOCKS_ENDPOINT)
    return new Map(blocks.map((block) => [block.slug, block.files]))
  },
  resource: 'block',
  title: 'Dynamic blocks',
}
