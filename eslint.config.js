import node from "@loopress/eslint-config/node";
import playwright from "eslint-plugin-playwright";

// Lints the Playwright suite (`e2e/`) and its config only: every package has its own config.
export default [
  { ignores: ["**/dist/**", "test-results/**", "playwright-report/**"] },
  ...node,
  { ...playwright.configs["flat/recommended"], files: ["e2e/**/*.ts"] },
  {
    languageOptions: {
      parserOptions: { projectService: true },
    },
  },
  {
    // Specs only: Sonar reads them as tests and skips this rule there, helpers/ are code.
    files: ["e2e/**/*.spec.ts"],
    rules: {
      // 17: every nested template literal builds a shell command or a path, rewriting each
      // one is churn in specs that cannot be run in bulk here.
      "sonarjs/no-nested-template-literals": "warn",
    },
  },
  {
    files: ["e2e/**/*.ts"],
    rules: {
      // Warn, not error: findings surfaced by the shared lint block that need a judgment call.
      // 1 each: plugin-manifest.spec.ts and rollback.spec.ts, the regexes run on short CLI output.
      "sonarjs/super-linear-regex": "warn",
      // 1: diff.spec.ts strips ANSI colors, the escape character is the point.
      "no-control-regex": "warn",
      // 1: composer-sync.spec.ts builds its title with String.raw.
      "playwright/valid-title": "warn",
      // 1: api-namespace.spec.ts, a parsed CLI payload typed by hand.
      "@typescript-eslint/no-unnecessary-condition": "warn",
      // The suite drives the developer's own `git` and `lps` from PATH, by design.
      "sonarjs/no-os-command-from-path": "off",
      // 1: theme-child.spec.ts sorts a copy inside an expect chain.
      "sonarjs/no-misleading-array-reverse": "warn",
    },
  },
];
