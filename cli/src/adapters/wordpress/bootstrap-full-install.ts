import type {WpClient} from './wp-client.js'

import {errorMessage} from '../../utils/narrow.js'
import {launchLocalBrowser} from '../browser/browser-launch.js'
import {downloadLatestFullZip} from './github-release.js'
import {createTempAdmin, deleteTempAdmin, type TempAdmin} from './temp-admin.js'

/**
 * Installs and activates Loopress Full on a site that doesn't have it yet: downloads the
 * latest release zip, creates a temporary admin (the only way to get `install_plugins` from
 * just an app password), drives the wp-admin upload UI headlessly, then removes the temp
 * account. Cleanup always runs, whether the install succeeded or not: the temp account never
 * stays alive waiting on a human, the fallback for a failed install is manual instructions
 * using the real user's own credentials, not the temp account.
 */
export async function bootstrapLoopressFull(wp: WpClient, siteUrl: string, log: (message: string) => void): Promise<void> {
  log('Downloading the latest Loopress Full release...')
  const zipPath = await downloadLatestFullZip()

  log('Creating a temporary admin account to install it...')

  // The temp account is a real administrator; it must never outlive this function, including
  // when the process is interrupted (Ctrl-C, or a hung/killed headless browser), from the request
  // that creates it on: the site finishes that request even when the CLI is gone.
  // removeTempAdmin() waits for the creation and memoises a single deletion, so the normal path
  // and either signal handler all await the same in-flight promise instead of racing or deleting
  // twice.
  let creation: Promise<TempAdmin> | undefined
  let cleanupPromise: Promise<void> | undefined
  const removeTempAdmin = async (): Promise<void> => {
    cleanupPromise ??= Promise.resolve(creation).then(async (admin) => {
      if (admin) await deleteTempAdmin(wp, admin)
    })
    return cleanupPromise
  }

  const interruption = {received: false}
  const onSignal = (signal: NodeJS.Signals): void => {
    interruption.received = true
    // Finish (or start) the deletion, surface a manual-removal hint if it fails since the normal
    // error path below won't run, then re-raise the signal with our handler gone so Node's
    // default termination runs with the right exit code.
    removeTempAdmin()
      .catch((error: unknown) => {
        log(`Could not make sure the temporary admin account is gone, run \`lps doctor\` to check. (${errorMessage(error)})`)
      })
      .finally(() => {
        process.removeListener('SIGINT', onSignal)
        process.removeListener('SIGTERM', onSignal)
        process.kill(process.pid, signal)
      })
  }

  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  let admin: TempAdmin
  try {
    creation = createTempAdmin(wp)
    admin = await creation
  } catch (error) {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    throw error
  }

  // Interrupted during the creation: the account is being removed, never log in with it. Never
  // settles, the signal handler ends the process once the removal is done.
  if (interruption.received) {
    return new Promise<never>(() => {
      // Left pending on purpose.
    })
  }

  let installError: unknown
  let cleanupError: unknown
  try {
    try {
      log('Installing and activating Loopress Full...')
      await runBrowserInstall(admin, siteUrl, zipPath)
      log('Loopress Full installed and activated.')
    } catch (error) {
      installError = error
    }

    log('Removing the temporary admin account...')
    try {
      await removeTempAdmin()
    } catch (error) {
      cleanupError = error
    }
  } finally {
    // Only stop guarding once the deletion has settled: a signal during the removal above must
    // still trigger (or await) cleanup rather than terminating the process with the account live.
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
  }

  const manualFallback = `Install it manually: upload ${zipPath} at ${siteUrl}/wp-admin/plugin-install.php?tab=upload`

  if (installError !== undefined && cleanupError !== undefined) {
    throw new Error(
      `Could not install Loopress Full automatically, and the temporary admin account could not be removed (${errorMessage(cleanupError)}). ${manualFallback}`,
      {cause: installError},
    )
  }

  if (cleanupError !== undefined) throw cleanupError instanceof Error ? cleanupError : new Error(errorMessage(cleanupError))

  if (installError !== undefined) {
    throw new Error(`Could not install Loopress Full automatically. ${manualFallback}`, {cause: installError})
  }
}

async function runBrowserInstall(admin: TempAdmin, siteUrl: string, zipPath: string): Promise<void> {
  const browser = await launchLocalBrowser()

  try {
    const page = await browser.newPage()

    await page.goto(`${siteUrl}/wp-login.php`, {waitUntil: 'domcontentloaded'})
    await page.fill('#user_login', admin.username)
    await page.fill('#user_pass', admin.password)
    await Promise.all([page.waitForLoadState('domcontentloaded'), page.click('#wp-submit')])

    await page.goto(`${siteUrl}/wp-admin/plugin-install.php?tab=upload`, {waitUntil: 'domcontentloaded'})
    await page.setInputFiles('#pluginzip', zipPath)
    await Promise.all([page.waitForLoadState('domcontentloaded'), page.click('input[name="install-plugin-submit"]')])

    // The activate link only appears after a successful install; its absence (a moved
    // selector, DISALLOW_FILE_MODS, an unexpected wp-admin state) means the install didn't
    // go through, not that activation is a separate optional step.
    const activateLink = await page.waitForSelector('a[href*="action=activate"]', {timeout: 15_000})
    await Promise.all([page.waitForLoadState('domcontentloaded'), activateLink.click()])
  } finally {
    await browser.close()
  }
}
