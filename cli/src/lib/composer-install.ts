import {spawn} from 'node:child_process'

import {findExecutable} from './executable.js'

export const COMPOSER_INSTALL_ARGS = ['install', '--no-dev', '--optimize-autoloader']
export const COMPOSER_INSTALL_COMMAND = `composer ${COMPOSER_INSTALL_ARGS.join(' ')}`

export type ComposerInstallResult = {ok: false; reason: string} | {ok: true}

// Runs `composer install --no-dev --optimize-autoloader` in `cwd`, output streamed to the terminal.
// Never throws: a missing Composer or a failed install is a result, an eject never fails because of it.
export async function runComposerInstall(cwd: string): Promise<ComposerInstallResult> {
  const composer = findExecutable('composer')
  if (composer === undefined) return {ok: false, reason: 'composer is not on the PATH'}

  return new Promise((resolve) => {
    // On Windows `composer` is `composer.bat`, which only a shell runs: quoted, for a path with spaces.
    const windows = process.platform === 'win32'
    const child = spawn(windows ? `"${composer}"` : composer, COMPOSER_INSTALL_ARGS, {cwd, shell: windows, stdio: 'inherit'})
    child.on('error', (error: NodeJS.ErrnoException) => {
      resolve({ok: false, reason: error.code === 'ENOENT' ? 'composer is not on the PATH' : error.message})
    })
    child.on('close', (code) => {
      resolve(code === 0 ? {ok: true} : {ok: false, reason: `${COMPOSER_INSTALL_COMMAND} failed (exit code ${code})`})
    })
  })
}
