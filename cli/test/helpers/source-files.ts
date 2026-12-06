import {readdirSync} from 'node:fs'
import {dirname, join, sep} from 'node:path'
import {fileURLToPath} from 'node:url'

export const srcDir = join(dirname(fileURLToPath(import.meta.url)), '../../src')
export const commandsDir = join(srcDir, 'commands')

export function sourceFiles(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

// Stryker credits a module's top-level code to the test that first loads it. A test file that
// imports commands from inside its tests would make every library those commands import
// "covered" by that test alone, which cannot see their constants: Stryker then runs only it on
// those mutants, and they survive. Awaited at the top of such a file, outside any test, this
// loads every module but the commands first, so their constants stay static mutants like in every
// other test file, and each test only claims its own command file.
export async function loadLibraries(): Promise<void> {
  await Promise.all(
    sourceFiles(srcDir)
      .filter((path) => !path.startsWith(commandsDir + sep))
      .map(async (path) => {
        await import(path)
      }),
  )
}
