import type {SiteCapabilities} from '../adapters/wordpress/capabilities.js'

import {fetchLibraryCollisions, formatLibraryCollision, LIBRARY_COLLISION_HINT} from '../adapters/wordpress/library-collisions.js'
import {findTempAdmins} from '../adapters/wordpress/temp-admin.js'
import {isApplicationPasswordsDisabled, isFirewallBlock, isForbiddenError, isNotFoundError} from '../adapters/wordpress/wp-client.js'
import {diagnoseWpSite} from '../adapters/wordpress/wp-site-diagnostic.js'
import {configManager} from '../config/project-config.manager.js'
import {LoopressCommand} from '../core/base.js'
import {formatRuntimeError, HOOK_FILES_RESOURCE, type RuntimeError} from '../core/php-files-command.js'
import {errorMessage} from '../utils/narrow.js'
import {pluralize} from '../utils/pluralize.js'

export type DoctorCheck = {message?: string; ok: boolean; title: string; warning?: boolean}

export type DoctorResult = {
  capabilities?: SiteCapabilities | undefined
  checks: DoctorCheck[]
  environment: string
  ok: boolean
  pluginVersion?: string | undefined
  project: string
  url: string
}

export default class Doctor extends LoopressCommand {
  static override description = 'Diagnose connection, plugin, credential and hook problems'
  static override enableJsonFlag = true
  static override examples = ['$ lps doctor', '$ lps doctor --env production']

  private readonly checks: DoctorCheck[] = []

  async run(): Promise<DoctorResult> {
    const {appPassword, name, url} = this.siteConfig
    const project = this.localConfig.projectId
      ? configManager.getProject(this.localConfig.projectId)
      : configManager.getCurrentProject()
    const projectName = project?.name ?? '(unknown)'

    this.out(`Project:      ${projectName}`)
    this.out(`Environment:  ${name}`)
    this.out(`URL:          ${url}`)
    this.out('')

    let capabilities: SiteCapabilities | undefined

    const isReachable = await this.check('WordPress REST API reachable', async () => {
      const diagnostic = await diagnoseWpSite(url, {browserAuth: false})
      if (!diagnostic.ok) throw new Error(diagnostic.reason)
    })

    if (isReachable) {
      if (appPassword) {
        // The namespace index answers regardless of which Loopress features are active, so a
        // 404 here can only mean the plugin itself is missing or outdated (WpClient's 404
        // message already says exactly that).
        const isInstalled = await this.check('Loopress plugin installed (loopress/v1 endpoints)', async () => this.wp.get('loopress/v1'))

        // wp/v2/users/me is WordPress core and requires authentication, so it validates the
        // application password without depending on any Loopress feature.
        const isAuthenticated = await this.check('Credentials accepted (authenticated request)', async () => {
          try {
            await this.wp.get('wp/v2/users/me')
          } catch (error) {
            if (isApplicationPasswordsDisabled(error)) {
              throw new Error(
                'Application Passwords are disabled for this account. Enable them for this user (a security plugin or the `wp_is_application_passwords_available` filter may turn them off), or use another account.',
                {cause: error},
              )
            }

            throw error
          }
        })

        // Skipped when the credentials were just rejected: it would only repeat that same 401.
        if (isAuthenticated) {
          // Without the plugin it would only repeat that same 404.
          if (isInstalled) capabilities = await this.checkCapabilities()
          await this.checkLeftoverTempAdmins()
          await this.checkHookErrors()
          await this.checkLibraryCollisions(capabilities)
        }
      } else {
        this.checks.push({
          message: `No credentials stored for ${url}. Run \`lps project config\` to add them.`,
          ok: false,
          title: 'Credentials configured',
        })
        this.out('✗ Credentials configured')
        this.out(`  No credentials stored for ${url}. Run \`lps project config\` to add them.`)
        this.out('- Remaining checks skipped without credentials.')
      }
    } else {
      this.out('- Remaining checks skipped while the site is unreachable.')
    }

    const failed = this.checks.filter((check) => !check.ok).length
    const ok = failed === 0

    this.out('')
    this.out(ok ? 'All checks passed.' : `${pluralize(failed, 'check')} failed.`)

    if (!ok) process.exitCode = 1

    return {capabilities, checks: this.checks, environment: name, ok, pluginVersion: capabilities?.version, project: projectName, url}
  }

  private async check(title: string, run: () => Promise<unknown>): Promise<boolean> {
    try {
      await run()
      this.checks.push({ok: true, title})
      this.out(`✓ ${title}`)
      return true
    } catch (error) {
      const message = errorMessage(error)
      this.checks.push({message, ok: false, title})
      this.out(`✗ ${title}`)
      this.out(`  ${message}`)
      return false
    }
  }

  // The CLI decides what to run from these, so an older plugin without them fails the doctor.
  // The rest is informational.
  private async checkCapabilities(): Promise<SiteCapabilities | undefined> {
    let capabilities: SiteCapabilities | undefined
    await this.check('Plugin recent enough for this CLI (loopress/v1/capabilities)', async () => {
      capabilities = await this.capabilities()
    })
    if (!capabilities) return undefined

    const {edition, environmentType, integrations, theme, version} = capabilities
    const state = (active: boolean | undefined) => {
      if (active === undefined) return 'needs Loopress Full'
      return active ? 'active' : 'none'
    }

    this.out(`- Plugin: Loopress ${edition === 'full' ? 'Full' : 'Light'} ${version}, environment type "${environmentType}"`)
    this.out(`- Integrations: ACF ${state(integrations.acf)}, forms ${state(integrations.form)}, snippets ${state(integrations.snippets)}`)
    this.out(`- Theme: ${theme.active} (${theme.isBlock ? 'block theme' : 'classic theme'})`)
    if (theme.child) {
      let childState = 'not pushed yet'
      if (theme.child.active) childState = 'active'
      else if (theme.child.exists) childState = 'not active, `lps theme activate`'
      this.out(`- Loopress child theme: ${theme.child.stylesheet}, ${childState}`)
    }

    // The REST API still answers then, and the front answers a 200 with an empty body.
    if (theme.parentMissing) {
      await this.check('Parent theme installed', () =>
        Promise.reject(new Error(`The active theme "${theme.active}" is a child of "${theme.template}", which is not installed: visitors get a blank page. Install "${theme.template}" again.`)),
      )
    }

    if (capabilities.multisite) {
      this.out('- Multisite network: not supported. Every site of the network shares the hooks, REST routes, blocks, apps, Composer dependencies and themes, so a push to one changes them all.')
    }

    return capabilities
  }

  // A hook that fails to load or throws while running doesn't break the site, it just quietly
  // does nothing, and its only trace is an error_log nobody reads on managed hosting.
  private async checkHookErrors(): Promise<void> {
    let lookup: {error: unknown} | {files: Array<{error?: string; filename: string; runtimeError?: RuntimeError}>}
    try {
      lookup = {files: await this.wp.get(HOOK_FILES_RESOURCE.endpoint)}
    } catch (error) {
      if (isNotFoundError(error)) return // Loopress Light has no hooks
      lookup = {error}
    }

    await this.check('Hooks load and run without errors', () => {
      if ('error' in lookup) throw lookup.error
      const files = Array.isArray(lookup.files) ? lookup.files : []
      const problems = files.flatMap((file) => [
        ...(file.error ? [`hooks/${file.filename}.php: ${file.error}`] : []),
        ...(file.runtimeError ? [`hooks/${file.filename}.php: ${formatRuntimeError(file.runtimeError)}`] : []),
      ])
      if (problems.length > 0) throw new Error(problems.join('\n  '))
      return Promise.resolve()
    })
  }

  // Report only, never deletes: a doctor run shouldn't change the site. A leftover is a live
  // administrator with a password nobody holds, so it fails the run. Credentials without
  // `list_users` can't look, which is informational, not a failure: nothing was found wrong.
  private async checkLeftoverTempAdmins(): Promise<void> {
    let lookup: {error: unknown} | {leftovers: Awaited<ReturnType<typeof findTempAdmins>>}
    try {
      lookup = {leftovers: await findTempAdmins(this.wp)}
    } catch (error) {
      lookup = {error}
    }

    if ('error' in lookup && isForbiddenError(lookup.error) && !isFirewallBlock(lookup.error)) {
      this.out('- Leftover temporary admin accounts: not checked, these credentials cannot list users.')
      return
    }

    await this.check('No leftover temporary admin accounts', () => {
      if ('error' in lookup) throw lookup.error
      if (lookup.leftovers.length > 0) {
        const names = lookup.leftovers.map((admin) => admin.username).join(', ')
        throw new Error(`Found ${names}, left by an interrupted Loopress Full install. Re-run \`lps project config\` to remove them, or delete them in wp-admin > Users.`)
      }

      return Promise.resolve()
    })
  }

  // A warning, not a failure: the site works, only with another plugin's copy of a library.
  private async checkLibraryCollisions(capabilities: SiteCapabilities | undefined): Promise<void> {
    if (!capabilities?.resources.includes('dependencies')) return // Loopress Light installs no libraries

    const collisions = await fetchLibraryCollisions(this.wp)
    if (collisions === null) {
      this.out('- Composer library collisions: not checked, the plugin did not report them (update it, or the diagnostics endpoint failed).')
      return
    }

    const title = 'Composer libraries served by their own copy'
    if (collisions.length === 0) {
      this.checks.push({ok: true, title})
      this.out(`✓ ${title}`)
      return
    }

    const message = [...collisions.map((collision) => formatLibraryCollision(collision)), LIBRARY_COLLISION_HINT].join('\n  ')
    this.checks.push({message, ok: true, title, warning: true})
    this.out(`! ${title}`)
    this.out(`  ${message}`)
  }

  private out(message: string): void {
    if (!this.jsonEnabled()) this.log(message)
  }

}
