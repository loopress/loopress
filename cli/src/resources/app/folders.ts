import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {readdirTolerant} from '../../adapters/files/readdir-tolerant.js'
import {APP_CONFIG_FILENAME, parseAppConfig} from './manifest.js'

// An app is known on the site by the `name` of its loopress.app.json, which its folder does not
// have to match. `folders`: the folder of each app, by name. `shared`: the names several folders
// declare, with those folders, left out of `folders`.
export type AppFolders = {folders: Map<string, string>; shared: Map<string, string[]>}

// The folders of the apps directory holding a loopress.app.json. Empty when it does not exist.
export async function appFolders(dir: string): Promise<AppFolders> {
  const entries = await readdirTolerant(dir, {withFileTypes: true})
  const dirNames = entries
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, APP_CONFIG_FILENAME)))
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b))
  const named = await Promise.all(dirNames.map(async (dirName) => ({dirName, name: await appNameOf(join(dir, dirName), dirName)})))
  const byName = Map.groupBy(named, ({name}) => name)

  const folders = new Map<string, string>()
  const shared = new Map<string, string[]>()
  for (const [name, group] of byName) {
    const [first] = group
    if (group.length > 1) shared.set(name, group.map(({dirName}) => dirName))
    else if (first) folders.set(name, first.dirName)
  }

  return {folders, shared}
}

export function sharedNameMessage(shared: ReadonlyMap<string, string[]>): string {
  const list = shared.entries().map(([name, dirNames]) => `"${name}" (${dirNames.join(', ')})`).toArray()
  return `Several app folders declare the same name: ${list.join('; ')}. Keep one folder per app, or change "name" in its ${APP_CONFIG_FILENAME}.`
}

// A config that does not parse is reported by whoever loads that app: here it only has its folder.
async function appNameOf(appDir: string, dirName: string): Promise<string> {
  const raw = await readFile(join(appDir, APP_CONFIG_FILENAME), 'utf8')
  try {
    return parseAppConfig(raw, appDir).name ?? dirName
  } catch {
    return dirName
  }
}
