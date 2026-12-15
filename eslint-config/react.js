import eslintReact from "@eslint-react/eslint-plugin";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";
import base from "./base.js";

export default tseslint.config(...base, {
  files: ["**/*.{ts,tsx}"],
  extends: [eslintReact.configs["recommended-typescript"]],
  languageOptions: {
    ecmaVersion: 2020,
    globals: globals.browser,
    parser: tseslint.parser,
  },
  plugins: {
    "react-hooks": reactHooks,
  },
  rules: {
    ...reactHooks.configs.recommended.rules,
    // `react-hooks` is the one hooks plugin: @eslint-react's copies would report every hooks problem twice.
    "@eslint-react/exhaustive-deps": "off",
    "@eslint-react/rules-of-hooks": "off",
    // Sonar's typescript:S6481: a context value object rebuilt on every render.
    "@eslint-react/no-unstable-context-value": "error",
  },
});
