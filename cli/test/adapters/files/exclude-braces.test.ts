import {join, resolve} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'

import {activateExclusions, isExcluded} from '../../../src/adapters/files/exclude.js'

const root = resolve('/project')
const excluded = (pattern: string, path: string): boolean => {
  activateExclusions({config: {environments: {production: {exclude: [pattern]}}}, cwd: root, envName: 'production', honors: true})
  return isExcluded(join(root, path))
}

afterEach(() => {
  activateExclusions({config: {}, cwd: root, envName: 'production', honors: true})
})

describe('exclude globs with braces', () => {
  it.each([
    ['hooks/{a,b}.php', 'hooks/a.php'],
    ['hooks/{a,b}.php', 'hooks/b.php'],
    ['routes/{a,[id]}.php', 'routes/a.php'],
    ['routes/{a,[id]}.php', 'routes/[id].php'],
    ['./apps/{games,quiz}/', 'apps/quiz/dist/app.js'],
    ['hooks/{a,b/c}.php', 'hooks/b/c.php'],
    ['hooks/{*,x}', 'hooks/.hidden.php'],
    ['{hooks,routes}/**/*.php', 'hooks/c.php'],
    ['hooks/{a,b}.php', 'hooks/{a,b}.php'],
  ])('%s excludes %s', (pattern, path) => {
    expect(excluded(pattern, path)).toBe(true)
  })

  it.each([
    ['hooks/{a,b}.php', 'hooks/c.php'],
    ['routes/{a,[id]}.php', 'routes/i.php'],
    // Like a brace-free `hooks/**`: what is in the folder, not the folder.
    ['{hooks,routes}/**', 'hooks'],
    ['hooks/{a,b}/**', 'hooks/a'],
  ])('%s does not exclude %s', (pattern, path) => {
    expect(excluded(pattern, path)).toBe(false)
  })

  it.each([
    ['routes/[order_id].php', 'routes/[order_id].php'],
    ['hooks/*.php', 'hooks/.hidden.php'],
    ['hooks/feature/', 'hooks/feature/a.php'],
    ['hooks/a**', 'hooks/a/b.php'],
    ['**.php', 'hooks/a.php'],
    ['hooks/"{a}".php', 'hooks/"{a}".php'],
    ['hooks/{a(*.php', 'hooks/{a(b.php'],
  ])('%s still excludes %s', (pattern, path) => {
    expect(excluded(pattern, path)).toBe(true)
  })
})
