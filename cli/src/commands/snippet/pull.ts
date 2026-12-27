import {Args} from '@oclif/core'

import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {LoopressCommand} from '../../core/base.js'
import {numericPrefixKey} from '../../core/find-orphaned-files.js'
import {buildMetaFile, buildSnippetFile, normalizeSnippet, SNIPPETS_ENDPOINT, type SnippetType, unsupportedLocation} from '../../resources/snippet/format.js'
import {handWrittenKeysById} from '../../resources/snippet/load.js'
import {pluralize} from '../../utils/pluralize.js'
import {toSlug} from '../../utils/to-slug.js'

const EXTENSIONS: Record<SnippetType, string> = {
  css: 'css',
  html: 'html',
  js: 'js',
  php: 'php',
  text: 'txt',
}

type PulledSnippet = {
  id: number
  name: string
}

type PullResult = {
  // Orphans left on disk for their uncommitted local changes.
  kept: string[]
  orphans: string[]
  pulled: PulledSnippet[]
  skipped: number
  status: 'dry-run' | 'success'
}

// The name of a pulled snippet's files, without their extension.
const baseName = (snippet: PulledSnippet): string => `${snippet.id}-${toSlug(snippet.name)}`

export default class Pull extends LoopressCommand {
  static override args = {
    path: Args.string({description: 'Path to snippets directory (overrides project config)'}),
  }

  static override description = 'Pull snippets from WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps snippet pull', '$ lps snippet pull ./snippets']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
  }

  async run(): Promise<PullResult> {
    const {args} = await this.parse(Pull)
    const {url} = this.siteConfig
    const path = resolveResourceDir('snippet', this.localConfig, args.path)

    this.log(`Pulling snippets from ${url}`)
    this.log(`Snippets path: ${path}`)

    const remoteList = await this.wp.get<Array<Record<string, unknown>>>(SNIPPETS_ENDPOINT)
    const snippets = remoteList.map((r) => normalizeSnippet(r))
    const named = snippets.filter((snippet) => snippet.name.trim())
    // Refused, with the location named, see unsupportedLocation().
    const unsupported = new Map(
      remoteList.flatMap((r) => {
        const location = unsupportedLocation(r)
        return location === null ? [] : [[Number(r.id), location] as const]
      }),
    )
    const pullable = named.filter((snippet) => !unsupported.has(snippet.id))
    const skipped = snippets.length - pullable.length

    // Files following the `<id>-<slug>` convention whose id is no longer in the current
    // remote list belong to a snippet that was deleted on WordPress. Left on disk, they'd
    // silently come back to life the next time `snippet push` runs.
    // A refused snippet still exists on WordPress: its files from an earlier pull are not orphans.
    const pulled = pullable.map((snippet) => ({id: snippet.id, name: snippet.name}))

    const handWritten = await handWrittenKeysById(path, new Set(pullable.map((snippet) => `${baseName(snippet)}.json`)))

    const {kept, orphans} = await this.pullDirectory(path, pullable, {
      alwaysCreateDir: true,
      dryRunMessage: `Would pull ${pluralize(snippets.length, 'snippet')} to ${path}`,
      files(snippet) {
        const base = baseName(snippet)
        return [
          {content: buildSnippetFile(snippet), path: `${base}.${EXTENSIONS[snippet.type]}`},
          {content: buildMetaFile(snippet, handWritten.get(snippet.id)), path: `${base}.json`},
        ]
      },
      orphanReason: 'whose snippet no longer exists on WordPress',
      orphans: {
        keep: new Set(named.map((snippet) => String(snippet.id))),
        matcher: {extensions: ['.json', ...Object.values(EXTENSIONS).map((ext) => `.${ext}`)], key: numericPrefixKey},
        resource: 'snippet',
      },
      pulledMessage: `Pulled ${pluralize(pullable.length, 'snippet')} to ${path}`,
      title: (snippet) => snippet.name,
    })

    if (this.dryRun) return {kept, orphans, pulled, skipped, status: 'dry-run'}

    const nameless = snippets.length - named.length
    if (nameless > 0) {
      this.warn(`${pluralize(nameless, 'snippet')} skipped because they have no name`)
    }

    for (const snippet of named) {
      const location = unsupported.get(snippet.id)
      if (location !== undefined) {
        this.warn(
          `Snippet "${snippet.name}" (id ${snippet.id}) skipped: its location "${location}" has no Loopress equivalent. Move it to header, body, footer, or for PHP everywhere, frontend, admin or once, then pull again.`,
        )
      }
    }

    return {kept, orphans, pulled, skipped, status: 'success'}
  }
}
