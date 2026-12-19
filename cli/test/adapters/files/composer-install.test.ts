import {PassThrough} from 'node:stream'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {COMPOSER_INSTALL_ARGS, runComposerInstall} from '../../../src/adapters/files/composer-install.js'

const spawn = vi.hoisted(() => vi.fn())
const findExecutable = vi.hoisted(() => vi.fn<(name: string) => string | undefined>())
vi.mock('cross-spawn', () => ({spawn}))
vi.mock('../../../src/adapters/files/executable.js', () => ({findExecutable}))

// A stream stands in for the ChildProcess: both are EventEmitters, and only events are used.
function fakeChild(): PassThrough {
  const child = new PassThrough()
  spawn.mockReturnValue(child)
  return child
}

describe('runComposerInstall', () => {
  beforeEach(() => {
    spawn.mockReset()
    findExecutable.mockReturnValue('/usr/local/bin/composer')
  })

  it('runs composer install --no-dev --optimize-autoloader in the folder and succeeds on exit 0', async () => {
    const child = fakeChild()
    const result = runComposerInstall('/out')
    child.emit('close', 0)
    expect(await result).toEqual({ok: true})
    expect(spawn).toHaveBeenCalledWith('/usr/local/bin/composer', COMPOSER_INSTALL_ARGS, expect.objectContaining({cwd: '/out', stdio: 'inherit'}))
    expect(COMPOSER_INSTALL_ARGS).toEqual(['install', '--no-dev', '--optimize-autoloader'])
  })

  it('reports a spawn that throws synchronously as a failure', async () => {
    spawn.mockImplementation(() => {
      throw new Error('unsafe path')
    })
    expect(await runComposerInstall('/out')).toEqual({ok: false, reason: 'unsafe path'})
  })

  it('reports Composer as missing when it is not on any absolute PATH entry', async () => {
    findExecutable.mockReturnValue(undefined)
    expect(await runComposerInstall('/out')).toEqual({ok: false, reason: 'composer is not on the PATH'})
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports Composer as missing when the spawn fails with ENOENT', async () => {
    const child = fakeChild()
    const result = runComposerInstall('/out')
    child.emit('error', Object.assign(new Error('spawn composer ENOENT'), {code: 'ENOENT'}))
    expect(await result).toEqual({ok: false, reason: 'composer is not on the PATH'})
  })

  it('reports a failed install with its exit code', async () => {
    const child = fakeChild()
    const result = runComposerInstall('/out')
    child.emit('close', 2)
    expect(await result).toEqual({ok: false, reason: expect.stringContaining('exit code 2')})
  })
})
