/* eslint-disable @typescript-eslint/no-unsafe-return -- JSON.parse returns any, it is only snapshotted */
import {readdirSync} from 'node:fs'
import {dirname, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const commandsDir = join(here, '../../src/commands')

function commandFiles(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return commandFiles(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

const files = commandFiles(commandsDir)
  .map((path) => relative(commandsDir, path).split(sep).join('/'))
  .toSorted((a, b) => a.localeCompare(b))

type CommandStatics = {
  aliases?: string[]
  args?: Record<string, unknown>
  description?: string
  examples?: unknown[]
  flags?: Record<string, unknown>
  hidden?: boolean
  summary?: string
}

// Flags carry functions (parsers, defaults): keep what a user sees in `--help`.
function describeFlag(flag: unknown): unknown {
  return JSON.parse(JSON.stringify(flag, (_key, value) => (typeof value === 'function' ? '[fn]' : value)))
}

// Pins the user-facing text of every command (help output, aliases, flags), so a reworded
// description, a dropped alias or a renamed flag is a deliberate, reviewed change.
describe('command metadata', () => {
  it.each(files)('%s', async (file) => {
    const mod = (await import(join(commandsDir, file))) as {default: CommandStatics}
    const Command = mod.default
    const flags = Object.fromEntries(Object.entries(Command.flags ?? {}).map(([name, flag]) => [name, describeFlag(flag)]))
    const args = Object.fromEntries(Object.entries(Command.args ?? {}).map(([name, arg]) => [name, describeFlag(arg)]))
    expect({
      aliases: Command.aliases,
      args,
      description: Command.description,
      examples: Command.examples,
      flags,
      hidden: Command.hidden,
      summary: Command.summary,
    }).toMatchSnapshot()
  })
})
