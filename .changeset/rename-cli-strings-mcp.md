---
"@loopress/mcp": minor
---

The MCP confirmation handshake is renamed. The `confirmToken` input and output field is now `confirmation` (the confirmation a dry run of the same tool returned: single use, expires, refused if the environment changed since), and a first call answers `status: "dryRun"` with its result under `dryRun` instead of `status: "preview"` and `preview`. There is no alias: clients must use the new names. `promote`'s arguments are described as "Environment to pull from" and "Environment to push to".
