import js from "@eslint/js";
import regexp from "eslint-plugin-regexp";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import globals from "globals";
import tseslint from "typescript-eslint";

// The quality layer shared by every preset: sonarjs and regexp everywhere, a few
// type-aware rules on TypeScript (through projectService), and the plain recommended
// rules on JavaScript files (scripts/*.mjs), which have no type information.
const quality = tseslint.config(
  sonarjs.configs.recommended,
  regexp.configs.recommended,
  {
    files: ["**/*.{js,mjs}"],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      // An `async` function with no `await` is a wrapper that hides a sync throw.
      "@typescript-eslint/require-await": "error",
    },
  }
);

// Only these unicorn rules: the whole preset is far too opinionated for the packages that
// do not already ship it. Kept apart because a config that already registers the `unicorn`
// plugin (eslint-config-oclif, through xo) cannot register it a second time.
export const unicornReplaceAll = tseslint.config({
  files: ["**/*.{js,mjs,ts,tsx}"],
  plugins: { unicorn },
  rules: {
    "unicorn/prefer-string-replace-all": "error",
    // Sonar's javascript:S7772: `node:fs`, not `fs`.
    "unicorn/prefer-node-protocol": "error",
  },
});

export default quality;
