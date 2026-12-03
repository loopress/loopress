import {spawn} from 'node:child_process'

export const COMPOSER_INSTALL_ARGS = ['install', '--no-dev', '--optimize-autoloader']
export const COMPOSER_INSTALL_COMMAND = `composer ${COMPOSER_INSTALL_ARGS.join(' ')}`

export type ComposerInstallResult = {ok: false; reason: string} | {ok: true}

// Runs `composer install --no-dev --optimize-autoloader` in `cwd`, output streamed to the terminal.
// Never throws: a missing Composer or a failed install is a result, an eject never fails because of it.
export async function runComposerInstall(cwd: string): Promise<ComposerInstallResult> {
  return new Promise((resolve) => {
    // Windows resolves `composer` to `composer.bat`, which only a shell finds. The command is a constant.
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- running the user's own composer is the point
    const child = spawn('composer', COMPOSER_INSTALL_ARGS, {cwd, shell: process.platform === 'win32', stdio: 'inherit'})
    child.on('error', (error: NodeJS.ErrnoException) => {
      resolve({ok: false, reason: error.code === 'ENOENT' ? 'composer is not on the PATH' : error.message})
    })
    child.on('close', (code) => {
      resolve(code === 0 ? {ok: true} : {ok: false, reason: `${COMPOSER_INSTALL_COMMAND} failed (exit code ${code})`})
    })
  })
}
