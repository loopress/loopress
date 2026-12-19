import {rotateAppPassword} from '../../adapters/wordpress/rotate-app-password.js'
import {configManager} from '../../config/project-config.manager.js'
import {LoopressCommand} from '../../core/base.js'

export default class Rotate extends LoopressCommand {
  static override description = 'Rotate the WordPress application password for the current (or --env) environment'
  static override examples = ['$ lps project rotate', '$ lps project rotate --env staging']

  // The rotation above always runs, regardless of age; the background age-check in
  // LoopressCommand would just redo the same work a second time right after.
  protected override async maybeAutoRotate(): Promise<void> {
    // Intentionally skipped, see above.
  }

  async run(): Promise<void> {
    const {appPassword, name, url} = this.siteConfig
    if (!appPassword) {
      this.error(`No credentials configured for ${url}. Run \`lps project config\` first.`)
    }

    this.log(`Rotating application password for ${url}...`)
    const rotated = await rotateAppPassword({...this.siteConfig, appPassword})
    configManager.setEnvironment(this.projectId, name, rotated)

    this.log('✓ New application password created and verified, previous one revoked.')
    this.logCiRefreshHint(name)
  }
}
