import {confirm} from '@inquirer/prompts'
import {existsSync} from 'node:fs'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {ComposerJson} from '../../resources/dependencies/composer.js'

import {isInteractive} from '../../adapters/prompts/interactive.js'
import {LoopressCommand} from '../../core/base.js'

export default class ComposerInit extends LoopressCommand {
  static override description = 'Create a composer.json for the PHP libraries of the site'
  static override examples = ['$ lps composer init', '$ lps composer init --dry-run']
  static override flags = {
    ...LoopressCommand.dryRunFlag,
  }

  async run(): Promise<void> {
    const composerJsonPath = join(process.cwd(), this.rootDir, 'composer.json')

    if (existsSync(composerJsonPath)) {
      if (!isInteractive()) {
        this.log('composer.json already exists, not overwriting (non-interactive terminal).')
        return
      }

      const isOverwrite = await confirm({default: false, message: 'composer.json already exists. Overwrite?'})
      if (!isOverwrite) {
        this.log('Aborted.')
        return
      }
    }

    if (this.dryRun) {
      this.log(`[dry-run] Would write composer.json to ${composerJsonPath}`)
      return
    }

    // PHP libraries only: plugins and themes live in loopress.json, and the server adds its own
    // repositories and installer-paths.
    const composerJson: ComposerJson = {
      name: 'loopress/site-dependencies',
      require: {},
    }

    await writeFile(composerJsonPath, JSON.stringify(composerJson, null, 2) + '\n', 'utf8')

    this.log(`Wrote composer.json to ${composerJsonPath}`)
    this.log('Add PHP libraries to require, then run `lps composer push`. WordPress.org plugins and themes go in loopress.json, not here.')
  }
}
