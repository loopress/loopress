import {confirm, input, select} from '@inquirer/prompts'
import {Command} from '@oclif/core'
import {existsSync} from 'node:fs'
import {join} from 'node:path'

import {ensureLfGitattributes, type LoopressLocalConfig, writeLocalConfig} from '../adapters/files/loopress-config.js'
import {isInteractive} from '../adapters/prompts/interactive.js'
import {configManager} from '../config/project-config.manager.js'

export default class Init extends Command {
  static override description = 'Create loopress.json in the current directory'
  static override examples = ['$ lps init']

  async run(): Promise<void> {
    await this.parse(Init)

    if (!isInteractive()) {
      this.error(
        'lps init asks its questions interactively and needs a terminal. In CI or scripts, commit a loopress.json instead (see the Getting Started documentation for the file format).',
      )
    }

    const configPath = join(process.cwd(), 'loopress.json')

    if (existsSync(configPath)) {
      const isOverwrite = await confirm({
        default: false,
        message: 'loopress.json already exists. Overwrite?',
      })
      if (!isOverwrite) {
        this.log('Aborted.')
        return
      }
    }

    const {projectId, projectLabel} = await this.resolveProjectChoice()

    const rootDir = await input({
      default: '.',
      message: 'Root directory',
    })

    // Resource directories are left out on purpose: every command falls back to its default
    // (adapters/files/resource-dirs.ts), and a custom name is a one-line edit in loopress.json.
    const config: LoopressLocalConfig = {projectId, rootDir}

    await writeLocalConfig(config)
    const isGitattributesUpdated = await ensureLfGitattributes()

    this.log(`\n✓ loopress.json created`)
    this.log(`  Project:  ${projectLabel}`)
    this.log(`  Root:     ${rootDir}`)

    if (isGitattributesUpdated) {
      this.log('✓ .gitattributes: LF line endings, so files match across macOS, Linux and Windows')
    }

    this.log(
      '\n→ Next: commit these files (run `git init` first if this is not a Git repository, then `git add loopress.json .gitattributes && git commit`), because `lps pull` refuses to run over uncommitted files. Then run `lps pull` to fetch what is already on the site, or `lps doctor` to verify the connection.',
    )
  }

  // When nothing is configured yet, the useful path is configuring a project right here, not
  // typing a project ID that points at nothing. Manual entry stays available as an explicit
  // choice, and as the fallback when the inline `project config` is declined or aborted.
  private async promptManualProjectId(): Promise<{projectId: string; projectLabel: string}> {
    const projectId = await input({
      message: 'Project ID',
      validate: (value) => (value.trim().length > 0 ? true : 'Project ID cannot be empty'),
    })
    return {projectId, projectLabel: projectId}
  }

  private async resolveProjectChoice(): Promise<{projectId: string; projectLabel: string}> {
    let projects = configManager.listProjects()

    if (projects.length === 0) {
      this.log('No projects configured yet.')
      const isRunConfig = await confirm({default: true, message: 'Run `lps project config` now to add one?'})

      if (!isRunConfig) {
        return this.promptManualProjectId()
      }

      await this.config.runCommand('project:config')
      projects = configManager.listProjects()

      if (projects.length === 0) {
        this.log('Still no project configured, falling back to manual entry.')
        return this.promptManualProjectId()
      }

      const [only] = projects
      if (only && projects.length === 1) {
        return {projectId: only.id, projectLabel: only.name}
      }
    }

    const choice = await select({
      choices: [...projects.map((p) => ({name: p.name, value: p.id})), {name: 'Enter a project ID manually', value: '__manual__'}],
      message: 'WordPress project',
    })

    if (choice === '__manual__') {
      return this.promptManualProjectId()
    }

    return {projectId: choice, projectLabel: projects.find((p) => p.id === choice)?.name ?? choice}
  }
}
