import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const seed = Number(process.env.VITEST_SEED ?? Date.now() % 2_147_483_647)
// Random order (files and tests) catches state leaking between tests. Replay a failing run with
// VITEST_SEED=<N>; Vitest prints the seed it used ("Running tests with seed").

export default defineConfig({
    plugins: [react()],
    test: {
    sequence: {seed, shuffle: {files: true, tests: true}},
    environment: 'happy-dom',
        setupFiles: [
            './frontend/wp-mocks.tsx',
            './frontend/test-setup.ts',
        ],
    },
});
