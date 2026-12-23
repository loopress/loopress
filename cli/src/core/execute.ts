import {flush, handle, run} from '@oclif/core'

// A prompt closed with Ctrl+C: @inquirer/prompts rejects it with an ExitPromptError.
export function isPromptCancel(error: unknown): boolean {
  return error instanceof Error && error.name === 'ExitPromptError'
}

// The `lps` entry point: oclif's own `execute`, except for a prompt closed with Ctrl+C, which
// oclif would print as a crash (`ExitPromptError: User force closed the prompt with SIGINT`,
// exit 1). It is a cancel: one line, and 130, the exit code of a process stopped by SIGINT, so a
// script tells it from a failure.
export async function execute(argv: string[], dir: string): Promise<void> {
  try {
    await run(argv, dir)
    await flush()
  } catch (error) {
    if (isPromptCancel(error)) {
      process.stderr.write('Aborted.\n')
      process.exitCode = 130
      return
    }

    await handle(error instanceof Error ? error : new Error(String(error)))
  }
}
