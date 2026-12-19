import quality from '@loopress/eslint-config/quality'
import vitest from '@vitest/eslint-plugin'
import oclif from 'eslint-config-oclif'
import prettier from 'eslint-config-prettier'
import {defineConfig, globalIgnores, includeIgnoreFile} from 'eslint/config'
import {fileURLToPath} from 'node:url'

import {boundaryZones} from './eslint.boundaries.mjs'

const gitignorePath = fileURLToPath(new URL('.gitignore', import.meta.url))

// The files that are the cloud by nature, exempt from the one-cloud-module rule.
const CLOUD_EXCEPTIONS = ['src/adapters/cloud/cloud.ts', 'src/commands/plugin/audit.ts', 'src/commands/project/link.ts', 'src/hooks/prerun.ts', 'src/hooks/finally.ts']

// The import rules of every source file: the descriptors are pure data, then the folder boundaries.
const sourceZones = [
  // The list of resources and their descriptors are pure data: loading them loads no
  // behavior (state, validation, rollback), so no module they reach can import them back.
  {
    from: ['./src/commands/**', './src/config/**', './src/core/**', './src/hooks/**', './src/adapters/**', './src/ports/**', './src/render/**', './src/utils/**', './src/resources/!(index|descriptor).ts', './src/resources/*/!(descriptor).ts'],
    message: 'A descriptor is pure data: import other descriptors and types from src/types/ only.',
    target: ['./src/resources/index.ts', './src/resources/descriptor.ts', './src/resources/*/descriptor.ts'],
  },
  ...boundaryZones,
]

export default defineConfig([
  includeIgnoreFile(gitignorePath),
  globalIgnores(['dist/**', 'tmp/**', 'src/types/*.generated.ts', 'demo/**']),
  // ponytail: eslint-plugin-mocha v10 (pinned by eslint-config-oclif) crashes on ESLint 10,
  // drop this filter once eslint-config-oclif ships eslint-plugin-mocha v11
  ...oclif.filter((config) => config.name !== 'mocha/recommended'),
  ...quality,
  prettier,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['vitest.config.ts', 'scripts/*.ts'],
        },
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'error',
      // Warn, not error: some loops must run in order (one push after another on a live site).
      'no-await-in-loop': 'warn',
      // Key order is behavior here (JSON written to disk, composer.json entries, which field
      // error is reported first): the autofix reorders them and breaks tests.
      'perfectionist/sort-objects': 'off',
      // Every oclif Command subclass declares `static description`/`static flags`/`static args`
      // plain (never `readonly`) by framework convention; flagging all of them is just noise.
      'sonarjs/public-static-readonly': 'off',
      // An empty function in src/ is a swallowed error or a forgotten body: say why with a comment.
      '@typescript-eslint/no-empty-function': 'error',
      // eslint-config-oclif's own override (`styles: {'node:path': {named: true}}`) is silently
      // ineffective against the newer eslint-plugin-unicorn pulled in by eslint-config-xo, so
      // named imports for node builtins ("import {join} from 'node:path'") still get flagged.
      'unicorn/import-style': 'off',
      // Wants private helpers declared before the public methods that call them, which directly
      // contradicts oclif's own perfectionist/sort-classes group order (public methods before
      // private ones). Can't satisfy both at once.
      'unicorn/consistent-class-member-order': 'off',
      // xo pins requireFlag: 'v', which tightens character-class escaping and risks turning valid
      // patterns into runtime SyntaxErrors. 'u' keeps the escaping rules and still fixes
      // non-ASCII matching (file names, post titles).
      'require-unicode-regexp': ['error', {requireFlag: 'u'}],
      // Flags established, unambiguous names (dryRun mirrors the --dry-run flag, disabled/active
      // match the API's own field names).
      'unicorn/consistent-boolean-name': 'off',
      // xo bans the `null` type outright (fixWith: 'undefined'), but this codebase uses `null`
      // as its established "absent value" sentinel throughout (config fields, lookups, parsed
      // JSON), including one type generated straight from a JSON schema that is `null`, not
      // `undefined`. The autofix only rewrites the type annotation, not the `return null`/`??
      // null` bodies behind it, which silently breaks the `tsc` build. Keep the rule's other,
      // unrelated bans (object/Buffer/empty-array-type).
      '@typescript-eslint/no-restricted-types': [
        'error',
        {
          types: {
            object: {
              fixWith: 'Record<string, unknown>',
              message: 'The `object` type is hard to use. Use `Record<string, unknown>` instead. See: https://github.com/typescript-eslint/typescript-eslint/pull/848',
            },
            Buffer: {
              message: 'Use Uint8Array instead. See: https://sindresorhus.com/blog/goodbye-nodejs-buffer',
              suggest: ['Uint8Array'],
            },
            '[]': "Don't use the empty array type `[]`. It only allows empty arrays. Use `SomeType[]` instead.",
            '[[]]': "Don't use `[[]]`. It only allows an array with a single element which is an empty array. Use `SomeType[][]` instead.",
            '[[[]]]': "Don't use `[[[]]]`. Use `SomeType[][][]` instead.",
          },
        },
      ],
    },
  },
  {
    // Stricter than the oclif/xo baseline: rules off by default that this codebase already
    // satisfies, or nearly does, enabled so it stays that way.
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-confusing-non-null-assertion': 'error',
      '@typescript-eslint/no-deprecated': 'error',
      '@typescript-eslint/no-implied-eval': 'error',
      '@typescript-eslint/no-misused-spread': 'error',
      '@typescript-eslint/no-redundant-type-constituents': 'error',
      '@typescript-eslint/no-unnecessary-boolean-literal-compare': 'error',
      // A type parameter that only appears in the return type is the same unchecked cast, moved
      // to the call site.
      '@typescript-eslint/no-unnecessary-type-parameters': 'error',
      // A cast is a claim the compiler can't check: narrow at the boundary instead (zod for a
      // parsed document, src/utils/narrow.ts for a caught error or an unknown record).
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      // Strings may be tested for truthiness: `if (!flags.name)` meaning "absent or empty" is
      // this codebase's idiom. Numbers and any may not, `0` is too easy to treat as missing.
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        {allowNullableBoolean: true, allowNullableObject: true, allowNullableString: true, allowNumber: false, allowString: true},
      ],
      // Every eslint-disable states why, inline ones included.
      '@eslint-community/eslint-comments/no-unlimited-disable': 'error',
      '@eslint-community/eslint-comments/require-description': ['error', {ignore: ['eslint-enable']}],
      'n/no-process-exit': 'error',
      'n/prefer-node-protocol': 'error',
      'sonarjs/no-collapsible-if': 'error',
      'sonarjs/no-commented-code': 'error',
      'sonarjs/no-inconsistent-returns': 'error',
      'sonarjs/no-nested-switch': 'error',
      'sonarjs/no-return-type-any': 'error',
      'unicorn/consistent-function-scoping': 'error',
      'unicorn/custom-error-definition': 'error',
      'unicorn/no-useless-undefined': 'error',
      'unicorn/require-array-sort-compare': 'error',
    },
  },
  {
    // The cloud is an adapter reached through one module (principles 3 and 8): adapters/cloud/cloud.ts for a
    // report sent after a command's own work, plus the few places that are the cloud by nature.
    files: ['src/**/*.ts'],
    ignores: CLOUD_EXCEPTIONS,
    rules: {
      'import-x/no-restricted-paths': [
        'error',
        {
          zones: [
            ...['account-token', 'api-client', 'cloud-budget', 'unlinked-report', 'telemetry-consent', 'sentry'].map((name) => ({
              from: `./src/adapters/cloud/${name}.ts`,
              message: 'Reach the cloud through adapters/cloud/cloud.ts (sendCloudReport), see eslint.config.mjs.',
              target: './src/**/*.ts',
            })),
            ...sourceZones,
          ],
        },
      ],
    },
  },
  {
    files: CLOUD_EXCEPTIONS,
    rules: {'import-x/no-restricted-paths': ['error', {zones: sourceZones}]},
  },
  // Reviewed exceptions. No eslint-disable comment in the code: a rule that does not fit some
  // code is turned off here, for the fewest files, saying why.
  {
    // The one unchecked cast of a REST response body, and tty-table's CJS-flavored typings:
    // each isolated in its own file.
    files: ['src/utils/json-contract.ts', 'src/render/tty-table.ts'],
    rules: {'@typescript-eslint/no-unnecessary-type-parameters': 'off', '@typescript-eslint/no-unsafe-type-assertion': 'off'},
  },
  {
    // This file writes PHP: `{$name}` is PHP string interpolation, not a mistyped `${name}`.
    files: ['src/core/eject.ts'],
    rules: {'unicorn/no-incorrect-template-string-interpolation': 'off'},
  },
  {
    // These tests exercise the plain http handling itself (refused unless the environment is
    // local): prefer-https would autofix their http:// URLs into https://, testing nothing.
    files: ['test/adapters/wordpress/wp-client.test.ts', 'test/commands/project/config.test.ts'],
    rules: {'sonarjs/no-clear-text-protocols': 'off', 'unicorn/prefer-https': 'off'},
  },
  {
    // Sources only: the test fakes are async by contract with the mocked signature.
    // xo's promise-function-async asks for `async` on anything returning a promise, the opposite
    // of require-await (an `async` with no `await` is just a wrapper), so only one can hold.
    files: ['src/**/*.ts'],
    rules: {
      '@typescript-eslint/promise-function-async': 'off',
      '@typescript-eslint/require-await': 'error',
    },
  },
  {
    // Under verbatimModuleSyntax `import {type X}` stays in the emitted JS as `import {} from`, a
    // runtime edge import-x/no-cycle does not see (it skips type-only imports). `import type` is
    // erased, so with it every edge no-cycle skips is really gone at runtime.
    files: ['src/**/*.ts'],
    rules: {'@typescript-eslint/no-import-type-side-effects': 'error'},
  },
  {
    // No import cycle through resources/, however long: the dispatching modules (core/resource-state.ts,
    // core/validate-local.ts, core/rollback-materialize.ts) load every behavior, so a behavior that
    // reached one of them back would load half-initialized.
    files: ['src/resources/**/*.ts'],
    rules: {'import-x/no-cycle': ['error', {ignoreExternal: true, maxDepth: Infinity}]},
  },
  {
    files: ['test/**/*.ts'],
    ...vitest.configs.recommended,
    rules: {
      ...vitest.configs.recommended.rules,
      // Vitest's `expect(value, message)` form labels a failing iteration inside a loop.
      'vitest/valid-expect': ['error', {maxArgs: 2}],
      // Tests poke at parsed JSON and mock call args, which are `any` by nature.
      '@typescript-eslint/no-unsafe-assignment': 'off',
      // Same reason: casting a fixture or a mock to the type under test is the point of a test.
      '@typescript-eslint/no-unsafe-type-assertion': 'off',
      // Mock stubs (`() => {}`) are the point of a test double.
      '@typescript-eslint/no-empty-function': ['error', {allow: ['arrowFunctions', 'asyncMethods']}],
      // The test fakes are async by contract with the mocked signature.
      '@typescript-eslint/require-await': 'off',
      // Mock factories and request handlers read best inline, next to the test that uses them.
      'unicorn/consistent-function-scoping': 'off',
    },
  },
])
