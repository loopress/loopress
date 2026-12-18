import {defineConfig} from 'vitest/config'

const requestedSeed = Number(process.env.VITEST_SEED)
// A missing or non-numeric VITEST_SEED falls back to a time-based seed (Vitest rejects NaN).
const seed = Number.isSafeInteger(requestedSeed) && process.env.VITEST_SEED ? requestedSeed : Date.now() % 2_147_483_647
// Random order (files and tests) catches state leaking between tests. Replay a failing run with
// VITEST_SEED=<N>; Vitest prints the seed it used ("Running tests with seed").

export default defineConfig({
  test: {
    sequence: {seed, shuffle: {files: true, tests: true}},
    environment: 'node',
    restoreMocks: true,
  },
})
