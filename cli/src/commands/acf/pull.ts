import {Args, Flags} from '@oclif/core'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import pMap from 'p-map'

import {fileInside} from '../../adapters/files/file-tree.js'
import {resolveResourceDir} from '../../adapters/files/resource-dirs.js'
import {asRecord, jsonFileContent, readJsonIfAny} from '../../adapters/files/write-json-file.js'
import {LoopressCommand} from '../../core/base.js'
import {basenameKey} from '../../core/find-orphaned-files.js'
import {ACF} from '../../resources/acf/descriptor.js'
import {ACF_OBJECT_TYPES, acfEndpoint, type AcfObjectType, getAcfKey, keepAcfFileForm} from '../../resources/acf/format.js'
import {canonicalAcf, normalizeAcf} from '../../resources/acf/state.js'

type AcfPullResult = {path: string; status: 'dry-run' | 'success'; types: AcfObjectType[]}

export default class Pull extends LoopressCommand {
  static override aliases = ['scf:pull']
  static override args = {
    path: Args.string({description: 'Path to ACF directory (overrides project config)'}),
  }

  static override description = 'Pull ACF field groups, post types, taxonomies and options pages from WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps acf pull', '$ lps acf pull --type field-groups']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
    ...LoopressCommand.overwriteFlag,
    ...LoopressCommand.yesFlag,
    type: Flags.option({description: 'Limit to specific ACF object types', multiple: true, options: ACF_OBJECT_TYPES})(),
  }

  async run(): Promise<AcfPullResult> {
    const {args, flags} = await this.parse(Pull)
    const {url} = this.siteConfig
    const path = resolveResourceDir(ACF.id, this.localConfig, args.path)
    const types = flags.type && flags.type.length > 0 ? flags.type : [...ACF_OBJECT_TYPES]

    this.log(`Pulling ACF configuration from ${url}`)
    this.log(`ACF path: ${path}`)

    await pMap(types, (type) => this.pullType(type, path), {concurrency: 1})

    return {path, status: this.dryRun ? 'dry-run' : 'success', types}
  }

  // A file that ACF would store as the site has it (defaults filled in) keeps its bytes. Otherwise
  // only what changed on the site changes in the file.
  private async fileContent(type: AcfObjectType, file: string, object: Record<string, unknown>): Promise<string | Uint8Array> {
    const existing = await readJsonIfAny(file)
    if (existing === undefined) return jsonFileContent(file, object)

    const tracked = asRecord(existing)
    const site = canonicalAcf(object)
    const [normalized] = await normalizeAcf(this.wp, type, [tracked])
    if (normalized === undefined) return jsonFileContent(file, object)
    if (isDeepStrictEqual(canonicalAcf(normalized), site)) return jsonFileContent(file, object, () => true)

    const kept = asRecord(keepAcfFileForm(tracked, canonicalAcf(normalized), site))
    // Written only when ACF reads it as the site's own object: anything else gets the full export.
    const [check] = await normalizeAcf(this.wp, type, [kept])
    return jsonFileContent(file, check !== undefined && isDeepStrictEqual(canonicalAcf(check), site) ? kept : object, () => false)
  }

  private async pullType(type: AcfObjectType, basePath: string): Promise<void> {
    const dir = join(basePath, type)
    const remoteList = await this.wp.get<Array<Record<string, unknown>>>(acfEndpoint(type))
    const withKey = remoteList.flatMap((object) => {
      const key = getAcfKey(object)
      return key === null ? [] : [{key, object}]
    })
    const skipped = remoteList.length - withKey.length

    // Every file in a type's subdirectory is unambiguously `<key>.json`: `key` is the stable
    // identity ACF itself already uses (see its own Local JSON mechanism), no numeric-id/slug
    // filename convention like snippets.
    await this.pullDirectory(dir, withKey, {
      dryRunMessage: `Would pull ${withKey.length} ${type} to ${dir}`,
      // The local file goes to the site to be normalized: never one outside `dir`.
      files: async ({key, object}) => [{content: await this.fileContent(type, fileInside(dir, `${key}.json`), object), path: `${key}.json`}],
      orphanReason: `in ${dir} no longer present on WordPress`,
      orphans: {keep: new Set(withKey.map(({key}) => key)), matcher: {extensions: ['.json'], key: basenameKey}, resource: 'acf', scope: `${type}/`},
      pulledMessage: `Pulled ${withKey.length} ${type} to ${dir}`,
      title: ({key}) => key,
    })

    if (this.dryRun) return

    if (skipped > 0) {
      this.warn(`${skipped} ${type} skipped because they have no key`)
    }
  }
}
