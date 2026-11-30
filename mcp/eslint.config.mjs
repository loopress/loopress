import {includeIgnoreFile} from '@eslint/compat'
import node from '@loopress/eslint-config/node'
import prettier from 'eslint-config-prettier'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const gitignorePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '.gitignore')

export default [
  includeIgnoreFile(gitignorePath),
  {ignores: ['dist/**']},
  ...node,
  prettier,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['*.config.ts'],
        },
      },
    },
  },
  {
    rules: {
      // package.json's `bin` field points at the compiled dist/server.js, not this source
      // file, so the rule can't see that the shebang is required for the packaged binary.
      'n/hashbang': 'off',
      // eslint-plugin-n's export-map resolver doesn't handle @modelcontextprotocol/sdk's
      // wildcard subpath export ("./*" -> "./dist/esm/*"): it flags server/mcp.js and
      // server/stdio.js as missing even though they resolve correctly (tsc agrees, and the
      // server runs).
      'n/no-missing-import': 'off',
    },
  },
  {
    files: ['test/**/*.ts'],
    rules: {
      // The test fakes are async by contract with the mocked signature.
      '@typescript-eslint/require-await': 'off',
      // The /tmp paths are fixture strings handed to code under test, not directories this
      // suite creates files in.
      'sonarjs/publicly-writable-directories': 'off',
    },
  },
  {
    files: ['src/**/*.ts'],
    rules: {
      // Warn, not error: the 8 findings below (surfaced by the shared lint block) each need a
      // judgment call or a refactor, not a mechanical fix.
      // 4: mutating-tool.ts, preview-fingerprint.ts, run-lps.ts (there `isTimedOut` is flagged
      // as always falsy because TypeScript does not see the timer callback assign it).
      '@typescript-eslint/no-unnecessary-condition': 'warn',
      // 2: mutating-tool.ts (23), snapshot.ts (16).
      'sonarjs/cognitive-complexity': 'warn',
      // 1 each: preview-fingerprint.ts, mutating-tool.ts.
      'sonarjs/no-nested-conditional': 'warn',
      'sonarjs/no-nested-template-literals': 'warn',
    },
  },
]
