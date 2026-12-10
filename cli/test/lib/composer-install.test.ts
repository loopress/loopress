import {PassThrough} from 'node:stream'
import {beforeEach, describe, expect, it, vi} from 'vitest'

import {COMPOSER_INSTALL_ARGS, runComposerInstall} from '../../src/lib/composer-install.js'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('cross-spawn', () => ({spawn}))

// A stream stands in for the ChildProcess: both are EventEmitters, and only events are used.
function fakeChild(): PassThrough {
  const child = new PassThrough()
  spawn.mockReturnValue(child)
  return child
}

describe('runComposerInstall', () => {
  beforeEach(() => {
    spawn.mockReset()
  })

  it('runs composer install --no-dev --optimize-autoloader in the folder and succeeds on exit 0', async () => {
    const child = fakeChild()
    const result = runComposerInstall('/out')
    child.emit('close', 0)
    expect(await result).toEqual({ok: true})
    expect(spawn).toHaveBeenCalledWith('composer', COMPOSER_INSTALL_ARGS, expect.objectContaining({cwd: '/out', stdio: 'inherit'}))
    expect(COMPOSER_INSTALL_ARGS).toEqual(['install', '--no-dev', '--optimize-autoloader'])
  })

  it('reports Composer as missing when it is not on the PATH', async () => {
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
