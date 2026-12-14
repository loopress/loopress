---
"@loopress/cli": minor
"@loopress/mcp": minor
---

Outside a Git repository (or without `git`), a pull now refuses to overwrite or delete an existing local file unless you pass `--overwrite`, because nothing can bring it back. It names the files and puts everything back. A pull that only creates files, or rewrites identical content, still goes through, and `--dry-run` lists the files and refuses nothing. Run `git init` to get an undo instead.
