import {rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

// `pretest:e2e` writes the CLI's command manifest. Left behind, it would hide from oclif a command
// that `pnpm watch` compiles afterward.
export default function removeManifest(): void {
  rmSync(fileURLToPath(new URL('../../cli/oclif.manifest.json', import.meta.url)), {force: true})
}
