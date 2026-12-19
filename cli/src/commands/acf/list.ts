import {Flags} from '@oclif/core'
import pMap from 'p-map'

import {SITE_REQUEST_CONCURRENCY} from '../../adapters/wordpress/wp-client.js'
import {LoopressCommand} from '../../core/base.js'
import {ACF_OBJECT_TYPES, acfEndpoint, getAcfKey} from '../../resources/acf/format.js'

export default class List extends LoopressCommand {
  static override aliases = ['scf:list']
  static override description = 'List ACF field groups, post types, taxonomies, and options pages currently on WordPress'
  static override enableJsonFlag = true
  static override examples = ['$ lps acf list', '$ lps acf list --type field-groups']
  static override flags = {
    type: Flags.option({description: 'Limit to specific ACF object types', multiple: true, options: ACF_OBJECT_TYPES})(),
  }

  async run(): Promise<Record<string, Array<Record<string, unknown>>>> {
    const {flags} = await this.parse(List)
    const types = flags.type && flags.type.length > 0 ? flags.type : [...ACF_OBJECT_TYPES]

    const byType: Record<string, Array<Record<string, unknown>>> = Object.fromEntries(
      await pMap(types, async (type) => [type, await this.wp.get<Array<Record<string, unknown>>>(acfEndpoint(type))] as const, {concurrency: SITE_REQUEST_CONCURRENCY}),
    )

    for (const [type, objects] of Object.entries(byType)) {
      this.log(`${type} (${objects.length}):`)

      if (objects.length === 0) {
        this.log('  (none)')
        this.log('')
        continue
      }

      for (const object of objects) {
        const title = typeof object.title === 'string' ? object.title : '(untitled)'
        this.log(`  ${getAcfKey(object) ?? '(no key)'}. ${title}`)
      }

      this.log('')
    }

    return byType
  }
}
