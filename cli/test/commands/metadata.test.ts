import {readdirSync} from 'node:fs'
import {dirname, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '../../src')
const commandsDir = join(srcDir, 'commands')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

// Stryker credits a module's top-level code to the test that first loads it. Loaded from a test
// below, the constants of every library a command imports would be checked only by these
// snapshots, which cannot see them. Load them here, outside any test, so they stay static mutants
// like in every other test file, and each test below only claims its own command file.
await Promise.all(sourceFiles(srcDir).filter((path) => !path.startsWith(commandsDir + sep)).map(async (path) => {
  await import(path)
}))

const files = sourceFiles(commandsDir)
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
  return JSON.parse(JSON.stringify(flag, (_key, value: unknown) => (typeof value === 'function' ? '[fn]' : value)))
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
