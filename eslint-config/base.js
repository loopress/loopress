import js from "@eslint/js";
import tseslint from "typescript-eslint";
import quality, { unicornReplaceAll } from "./quality.js";

export default tseslint.config(
  { ignores: ["dist"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
  },
  ...quality,
  ...unicornReplaceAll
);
