import reactConfig from '@loopress/eslint-config/react';

export default [
    { ignores: ['build', 'vendor', 'node_modules', 'assets'] },
    ...reactConfig,
    {
        // Scoped like the shared config's typescript-eslint block, which registers the plugin.
        files: ['**/*.{ts,tsx}'],
        rules: {
            // Destructuring a prop out to keep it from reaching `...rest` is intentional.
            '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
        },
    },
    {
        // Local and CI build scripts run git and composer from the developer's own PATH.
        files: ['scripts/**'],
        rules: {
            'sonarjs/no-os-command-from-path': 'off',
        },
    },
    {
        // Test doubles stand in for loosely typed WordPress globals and components.
        files: ['frontend/**/*.test.{ts,tsx}', 'frontend/wp-mocks.tsx', 'frontend/test-setup.ts'],
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
        },
    },
    {
        // Types for the WordPress globals and @wordpress/components are looser than their runtime
        // values, so defensive access and WP-only props trip these rules without being bugs.
        files: ['frontend/**/*.{ts,tsx}'],
        rules: {
            '@typescript-eslint/no-unnecessary-condition': 'off',
            '@typescript-eslint/no-floating-promises': 'off',
            '@typescript-eslint/no-misused-promises': 'off',
            'sonarjs/deprecation': 'off',
            'sonarjs/different-types-comparison': 'off',
        },
    },
    {
        // Test doubles and mount helpers are async by contract without awaiting anything.
        files: ['frontend/**/*.test.{ts,tsx}'],
        rules: {
            '@typescript-eslint/require-await': 'off',
            'sonarjs/parameterized-tests': 'off',
            'sonarjs/no-unenclosed-multiline-block': 'off',
        },
    },
];
