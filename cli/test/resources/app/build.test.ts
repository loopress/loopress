import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'

import {buildApp, detectPackageManager} from '../../../src/resources/app/build.js'

describe('app-build', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lps-app-build-test-'))
    // Stops the lockfile walk here, whatever lives above the temp dir.
    mkdirSync(join(dir, '.git'))
  })

  afterEach(() => {
    // Windows keeps the directory locked a moment after the spawned build exits (EBUSY).
    rmSync(dir, {force: true, maxRetries: 5, recursive: true})
  })

  describe('detectPackageManager', () => {
    it('prefers the packageManager field', () => {
      writeFileSync(join(dir, 'yarn.lock'), '')
      expect(detectPackageManager(dir, 'pnpm@9.0.0')).toBe('pnpm')
    })

    it('ignores a packageManager outside the allowlist', () => {
      expect(detectPackageManager(dir, 'rm -rf /@1')).toBe('npm')
    })

    it('finds the lockfile of an enclosing workspace', () => {
      writeFileSync(join(dir, 'pnpm-lock.yaml'), '')
      const appDir = join(dir, 'apps', 'search')
      mkdirSync(appDir, {recursive: true})

      expect(detectPackageManager(appDir)).toBe('pnpm')
    })

    it('falls back to npm at the repository root', () => {
      expect(detectPackageManager(dir)).toBe('npm')
    })

    it('falls back to npm at the filesystem root', () => {
      expect(detectPackageManager('/')).toBe('npm')
    })
  })

  describe('buildApp', () => {
    // These spawn a real npm: a cold start alone can pass vitest's 5 s default on a Windows runner.
    const SPAWN_TIMEOUT_MS = 90_000

    const writePackage = (scripts: Record<string, string>) => {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({packageManager: 'npm@10.0.0', scripts}))
    }

    it('does nothing without a package.json', async () => {
      expect(await buildApp(dir)).toBeUndefined()
    })

    it('does nothing without a build script', async () => {
      writePackage({test: 'true'})
      expect(await buildApp(dir)).toBeUndefined()
    })

    it('does nothing without any script', async () => {
      writeFileSync(join(dir, 'package.json'), '{}')
      expect(await buildApp(dir)).toBeUndefined()
    })

    it('runs the build script in the app directory', async () => {
      writePackage({build: 'node -e "require(\'fs\').writeFileSync(\'built\', \'\')"'})

      expect(await buildApp(dir)).toBe('npm run build')
      expect(existsSync(join(dir, 'built'))).toBe(true)
    }, SPAWN_TIMEOUT_MS)

    it('fails with the build output and an install hint', async () => {
      writePackage({build: 'node -e "console.error(\'boom\'); process.exit(3)"'})

      await expect(buildApp(dir)).rejects.toThrow(/`npm run build` failed[\s\S]*boom[\s\S]*run `npm install`/u)
    }, SPAWN_TIMEOUT_MS)

    it('keeps only the last 20 lines of stdout and stderr, without the install hint once installed', async () => {
      mkdirSync(join(dir, 'node_modules'))
      writePackage({
        build: 'node -e "for (let i = 1; i <= 30; i++) console.log(\'line \' + i); console.error(\'err-line\'); process.exit(3)"',
      })
      const started: string[] = []

      const error = await buildApp(dir, (command) => {
        started.push(command)
      }).catch((error_: unknown) => error_ as Error)

      expect(started).toEqual(['npm run build'])
      expect(error).toBeInstanceOf(Error)
      const {message} = error as Error
      expect(message.startsWith('`npm run build` failed (exit code 3):\n')).toBe(true)
      expect(message).toContain('line 30')
      expect(message).toContain('err-line')
      expect(message).not.toContain('line 1\n')
      expect(message).not.toContain('line 10\n')
      expect(message.split('\n')).toHaveLength(21)
      expect(message).not.toContain('node_modules is missing')
    }, SPAWN_TIMEOUT_MS)
  })
})
