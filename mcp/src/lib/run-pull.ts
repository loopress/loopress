import {findPathOutside} from './confine-paths.js'
import {LpsResult, runLps, RunLpsOptions} from './run-lps.js'

export function pullOutsideMessage(path: string): string {
  return (
    `Refusing to pull into "${path}": it is outside the working directory. ` +
    'A pull writes (and for mirrored directories deletes) local files, so MCP only does it inside the working directory. Run this pull with `lps`.'
  )
}

// Every MCP tool that pulls into local files goes through here: a path argument, or a resource
// directory (set in loopress.json or default), resolving outside the working directory is refused
// before `lps` runs, and so is a symlink inside one of them.
export async function runPull<T>(args: string[], options: RunLpsOptions = {}): Promise<LpsResult<T>> {
  const outside = await findPathOutside(options.cwd ?? process.cwd(), args, {nested: true})
  if (outside) return {error: {message: pullOutsideMessage(outside), name: 'PATH_OUTSIDE_WORKING_DIRECTORY'}, ok: false}
  return runLps<T>(args, options)
}
