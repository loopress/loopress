import {confirm} from '@inquirer/prompts'

import {isCi} from '../../utils/ci.js'

// Whether prompts can be shown at all: a real terminal on both ends, and not a CI runner.
// CI=1 with a pseudo-TTY still counts as non-interactive, which is what CI users expect.
// Every command that prompts routes its decision through this so the CLI never hangs on a
// question nobody can answer.
export function isInteractive(): boolean {
  return process.stdin.isTTY && process.stdout.isTTY && !isCi()
}

// The "about to uninstall N plugins/themes from the site" gate shared by `plugin push`,
// `composer push` and `theme version push`. Returns whether the caller may proceed: nothing to
// remove or --yes pass straight through; otherwise the user is asked and a "no" returns false so
// the caller can abort. In a non-interactive shell nobody can answer, so it throws instead of
// uninstalling silently: re-run with --yes.
export function confirmUninstall(toRemove: string[], yes: boolean): Promise<boolean> {
  if (yes || toRemove.length === 0) return Promise.resolve(true)
  if (!isInteractive()) {
    return Promise.reject(new Error(`Pushing would uninstall ${toRemove.join(', ')} from the site but there is no terminal to confirm. Re-run with --yes to confirm.`))
  }

  return confirm({default: false, message: `Uninstall ${toRemove.join(', ')} from the site?`})
}
