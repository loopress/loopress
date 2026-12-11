import node from "@loopress/eslint-config/node";
import eslintPluginAstro from "eslint-plugin-astro";

export default [
  { ignores: [".astro", "dist", "public"] },
  ...node,
  ...eslintPluginAstro.configs.recommended,
  {
    rules: {
      // `astro:content`, `virtual:starlight/*` and extensionless TypeScript imports are resolved
      // by Vite and tsc, not by eslint-plugin-n's Node resolver.
      "n/no-missing-import": "off",
      // Warn, not error: 7 capturing groups that no code reads (astro.config.mjs,
      // scripts/check-cli-commands.mjs, Head.astro). Turning them into `(?:...)` is safe only
      // after checking each caller does not index the match by position.
      "regexp/no-unused-capturing-group": "warn",
      // Destructuring a key out to drop it from `...rest` is intentional (astro.config.mjs).
      "no-unused-vars": ["error", { ignoreRestSiblings: true }],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    rules: {
      // These are CI check scripts: a non-zero exit code is their whole output.
      "n/no-process-exit": "off",
    },
  },
];
