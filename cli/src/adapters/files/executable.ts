import {accessSync, constants, statSync} from 'node:fs'
import {delimiter, isAbsolute, join} from 'node:path'

// The absolute path of the `name` program, looked up on PATH in order (with PATHEXT's extensions
// on Windows) the way a shell does, or undefined when it is not installed. Relative PATH entries
// (`.`, `bin`) are skipped: they would run whatever the current directory holds under that name.
// Running the absolute path, not the bare name, makes it explicit which program runs.
export function findExecutable(name: string): string | undefined {
  const extensions = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';') : ['']
  const dirs = (process.env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir))
  return dirs.flatMap((dir) => extensions.map((extension) => join(dir, name + extension))).find((path) => isExecutableFile(path))
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}
