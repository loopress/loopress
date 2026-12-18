import {configDefaults, defineConfig} from 'vitest/config'

// Stryker runs the tests from a copy under .stryker-tmp/sandbox-*, where `../wordpress-plugin`
// and `../documentation` no longer exist: the docs matrix test reads sibling packages, so it
// stays out of the mutation run (CI still runs it normally).
const inStryker = process.env.STRYKER_MUTATOR_WORKER !== undefined

const requestedSeed = Number(process.env.VITEST_SEED)
// A missing or non-numeric VITEST_SEED falls back to a time-based seed (Vitest rejects NaN).
const seed = Number.isSafeInteger(requestedSeed) && process.env.VITEST_SEED ? requestedSeed : Date.now() % 2_147_483_647
// Random order (files and tests) catches state leaking between tests. Replay a failing run with
// VITEST_SEED=<N>; Vitest prints the seed it used ("Running tests with seed").

export default defineConfig({
  test: {
    sequence: {seed, shuffle: {files: true, tests: true}},
    environment: 'node',
    exclude: inStryker ? [...configDefaults.exclude, 'test/docs/capability-matrix.test.ts'] : configDefaults.exclude,
    restoreMocks: true,
    setupFiles: ['./test/setup.ts'],
    // Windows runners are slow under parallel load; the 5s default flakes on fs-heavy tests
    testTimeout: 20_000,
  },
})
