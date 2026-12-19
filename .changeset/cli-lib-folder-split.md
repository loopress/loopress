---
"@loopress/cli": patch
---

Internal: the CLI sources are split into `core/`, `resources/`, `ports/`, `adapters/`, `render/` and `utils/`, with the import rules between them checked by `pnpm lint`. No change in behavior.
