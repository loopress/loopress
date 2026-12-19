import type {LoopressLocalConfig} from '../utils/loopress-config.js'
import type {WpClient} from './wp-client.js'

// What a command lends the plain functions split out of LoopressCommand (lib/base.ts): its site
// client, its loopress.json, its output and its project root. `wp` is read on demand: a command
// without credentials fails only when something actually reaches the site.
export type CommandContext = {
  error: (message: string) => never
  localConfig: LoopressLocalConfig
  log: (message: string) => void
  rootDir: string
  warn: (message: string) => void
  readonly wp: WpClient
}
