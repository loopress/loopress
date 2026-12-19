import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {ResourceValidator} from '../../adapters/files/validate-files.js'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {errorMessage} from '../../utils/narrow.js'
import {APP_CONFIG_FILENAME, parseAppConfig} from './manifest.js'

// Each `<apps dir>/<name>/loopress.app.json` must parse. The build output is not checked: CI
// validates before it builds, and `lps push` builds the app itself.
export const validateApps: ResourceValidator = async (dir, problems) => {
  const entries = await readdirTolerant(dir, {withFileTypes: true})
  const dirs = entries.filter((entry) => entry.isDirectory()).toSorted((a, b) => a.name.localeCompare(b.name))
  const checked = await Promise.all(
    dirs.map(async (entry) => {
      const configPath = join(dir, entry.name, APP_CONFIG_FILENAME)
      let raw: string
      try {
        raw = await readFile(configPath, 'utf8')
      } catch {
        return 0
      }

      try {
        parseAppConfig(raw, join(dir, entry.name))
      } catch (error) {
        problems.push({file: configPath, message: errorMessage(error)})
      }

      return 1
    }),
  )
  return checked.reduce<number>((total, count) => total + count, 0)
}
