import {beforeEach, describe, expect, it, vi} from 'vitest'

import {type WpClient} from '../../../src/adapters/wordpress/wp-client.js'

const {createTempAdminMock, deleteTempAdminMock, downloadLatestFullZipMock, launchLocalBrowserMock} = vi.hoisted(
  () => ({
    createTempAdminMock: vi.fn(),
    deleteTempAdminMock: vi.fn(),
    downloadLatestFullZipMock: vi.fn(),
    launchLocalBrowserMock: vi.fn(),
  }),
)

vi.mock('../../../src/adapters/wordpress/github-release.js', () => ({downloadLatestFullZip: downloadLatestFullZipMock}))
vi.mock('../../../src/adapters/wordpress/temp-admin.js', () => ({
  createTempAdmin: createTempAdminMock,
  deleteTempAdmin: deleteTempAdminMock,
}))
vi.mock('../../../src/adapters/browser/browser-launch.js', () => ({launchLocalBrowser: launchLocalBrowserMock}))

const {bootstrapLoopressFull} = await import('../../../src/adapters/wordpress/bootstrap-full-install.js')

function fakeWorkingBrowser() {
  const element = {click: vi.fn().mockResolvedValue(undefined)}
  const page = {
    click: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    goto: vi.fn().mockResolvedValue(undefined),
    setInputFiles: vi.fn().mockResolvedValue(undefined),
    waitForLoadState: vi.fn().mockResolvedValue(undefined),
    waitForSelector: vi.fn().mockResolvedValue(element),
  }
  const browser = {close: vi.fn().mockResolvedValue(undefined), newPage: vi.fn().mockResolvedValue(page)}
  return {browser, element, page}
}

describe('bootstrapLoopressFull', () => {
  const wp = {} as unknown as WpClient
  const admin = {id: 7, password: 'x', username: 'lps-temp-abc'}
  const log = vi.fn<(message: string) => void>()

  beforeEach(() => {
    vi.clearAllMocks()
    downloadLatestFullZipMock.mockResolvedValue('/fake/lps-loopress-full-xyz/loopress-full.zip')
    createTempAdminMock.mockResolvedValue(admin)
    deleteTempAdminMock.mockResolvedValue(undefined)
  })

  it('installs successfully and always cleans up the temp admin', async () => {
    const {browser, element, page} = fakeWorkingBrowser()
    launchLocalBrowserMock.mockResolvedValue(browser)

    await expect(bootstrapLoopressFull(wp, 'https://example.com', log)).resolves.toBeUndefined()

    expect(deleteTempAdminMock).toHaveBeenCalledWith(wp, admin)
    expect(log).toHaveBeenCalledWith('Downloading the latest Loopress Full release...')
    expect(log).toHaveBeenCalledWith('Creating a temporary admin account to install it...')
    expect(log).toHaveBeenCalledWith('Installing and activating Loopress Full...')
    expect(log).toHaveBeenCalledWith('Loopress Full installed and activated.')
    expect(log).toHaveBeenCalledWith('Removing the temporary admin account...')

    expect(page.goto).toHaveBeenNthCalledWith(1, 'https://example.com/wp-login.php', {waitUntil: 'domcontentloaded'})
    expect(page.fill).toHaveBeenCalledWith('#user_login', 'lps-temp-abc')
    expect(page.fill).toHaveBeenCalledWith('#user_pass', 'x')
    expect(page.click).toHaveBeenCalledWith('#wp-submit')

    expect(page.goto).toHaveBeenNthCalledWith(2, 'https://example.com/wp-admin/plugin-install.php?tab=upload', {
      waitUntil: 'domcontentloaded',
    })
    expect(page.setInputFiles).toHaveBeenCalledWith('#pluginzip', '/fake/lps-loopress-full-xyz/loopress-full.zip')
    expect(page.click).toHaveBeenCalledWith('input[name="install-plugin-submit"]')

    expect(page.waitForSelector).toHaveBeenCalledWith('a[href*="action=activate"]', {timeout: 15_000})
    expect(element.click).toHaveBeenCalled()

    // waitForLoadState('domcontentloaded') is called 3 times (after login, after plugin upload,
    // after activation); assert every call individually so a mutated call (e.g. '') can't hide
    // behind the other two still passing the right argument.
    expect(page.waitForLoadState.mock.calls).toEqual([['domcontentloaded'], ['domcontentloaded'], ['domcontentloaded']])

    expect(browser.close).toHaveBeenCalled()
  })

  it('falls back to manual instructions when the install fails, and still cleans up', async () => {
    launchLocalBrowserMock.mockRejectedValue(new Error('No local browser found.'))

    const error = (await bootstrapLoopressFull(wp, 'https://example.com', log).catch((error_: unknown) => error_)) as Error

    expect(error.message).toMatch(
      /Could not install Loopress Full automatically\..*upload \/fake\/lps-loopress-full-xyz\/loopress-full\.zip at https:\/\/example\.com\/wp-admin\/plugin-install\.php\?tab=upload/su,
    )
    expect(error.cause).toBeInstanceOf(Error)
    expect((error.cause as Error).message).toBe('No local browser found.')
    expect(deleteTempAdminMock).toHaveBeenCalledWith(wp, admin)
    expect(log).not.toHaveBeenCalledWith('Loopress Full installed and activated.')
  })

  it('surfaces both failures when the install fails and cleanup also fails', async () => {
    launchLocalBrowserMock.mockRejectedValue(new Error('No local browser found.'))
    deleteTempAdminMock.mockRejectedValue(new Error('Temporary admin account "lps-temp-abc" (id 7) still exists.'))

    const error = (await bootstrapLoopressFull(wp, 'https://example.com', log).catch((error_: unknown) => error_)) as Error

    expect(error.message).toMatch(
      /Could not install Loopress Full automatically, and the temporary admin account could not be removed.*still exists/su,
    )
    expect(error.cause).toBeInstanceOf(Error)
    expect((error.cause as Error).message).toBe('No local browser found.')
  })

  it('surfaces the cleanup failure alone when install succeeds but cleanup fails', async () => {
    const {browser} = fakeWorkingBrowser()
    launchLocalBrowserMock.mockResolvedValue(browser)
    deleteTempAdminMock.mockRejectedValue(new Error('Temporary admin account "lps-temp-abc" (id 7) still exists.'))

    await expect(bootstrapLoopressFull(wp, 'https://example.com', log)).rejects.toThrow(/still exists/u)
  })

  it('removes the temp admin when interrupted while the site is still creating it', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    const creation = Promise.withResolvers<typeof admin>()
    createTempAdminMock.mockReturnValue(creation.promise)
    launchLocalBrowserMock.mockRejectedValue(new Error('No local browser found.'))
    const listeners = process.listeners('SIGINT')

    const install = bootstrapLoopressFull(wp, 'https://example.com', log).catch((error: unknown) => error)
    await vi.waitFor(() => { expect(createTempAdminMock).toHaveBeenCalled() })
    const added = process.listeners('SIGINT').filter((listener) => !listeners.includes(listener))
    expect(added).toHaveLength(1)
    added[0]?.('SIGINT')
    expect(deleteTempAdminMock).not.toHaveBeenCalled()
    creation.resolve(admin)
    await install
    await vi.waitFor(() => { expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT') })

    expect(deleteTempAdminMock).toHaveBeenCalledExactlyOnceWith(wp, admin)
    expect(process.listeners('SIGINT')).toEqual(listeners)
    kill.mockRestore()
  })

  it('stops listening for signals when the temp admin cannot be created', async () => {
    createTempAdminMock.mockRejectedValue(new Error('Request failed (403)'))
    const listeners = process.listeners('SIGINT')

    await expect(bootstrapLoopressFull(wp, 'https://example.com', log)).rejects.toThrow('Request failed (403)')

    expect(process.listeners('SIGINT')).toEqual(listeners)
    expect(deleteTempAdminMock).not.toHaveBeenCalled()
  })
})
