import reactConfig from "@loopress/eslint-config/react";
import eslintPluginAstro from "eslint-plugin-astro";
import eslintPluginPrettier from "eslint-plugin-prettier/recommended";

export default [
  {
    ignores: [
      ".astro",
      ".vercel",
      "dist",
      // eslint-plugin-astro's parser fails on a `<pre>` block in these three prototype pages.
      "src/dev/pages/loop-1[0-2].astro",
    ],
  },
  ...reactConfig,
  ...eslintPluginAstro.configs.recommended,
  {
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "server-only",
              message:
                "TanStack Start does not use the Next.js `server-only` package. Rename the module to `*.server.ts` or mark it with `@tanstack/react-start/server-only`.",
            },
          ],
        },
      ],
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
  // No prettier plugin for .astro files in this repo: leave them to eslint-plugin-astro.
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      // react-hook-form's handleSubmit returns a promise by design.
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      // 1: ui/form.tsx (shadcn).
      "@typescript-eslint/no-unnecessary-condition": "warn",
    },
  },
  {
    rules: {
      // Warn, not error: findings surfaced by the shared lint block that need a judgment call.
      // 13: nested ternaries in .astro templates, each one a small refactor.
      "sonarjs/no-nested-conditional": "warn",
      // 4: zod `.email()` / `.flatten()` (contact.ts, api/contact.ts, api/subscribe.ts) have
      // replacements that change the parsed error shape.
      "sonarjs/deprecation": "warn",
      // 2: ContactForm.tsx, ui/button.tsx (shadcn).
      "sonarjs/prefer-read-only-props": "warn",
      // 1: dev/index.astro.
      "sonarjs/no-nested-template-literals": "warn",
    },
  },
  { ...eslintPluginPrettier, files: ["**/*.{js,mjs,ts,tsx}"] },
];
