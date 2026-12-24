import type {ResourceDirKind} from '../adapters/files/resource-dirs.js'
import type {WpClient} from '../adapters/wordpress/wp-client.js'
import type {ResourceState} from '../core/diff-state.js'

// A resource `lps diff` knows how to compare. `remote` reads and normalizes the live state
// from WordPress; `local` reads and normalizes the same shape from the tracked files. Both
// project to the exact same "canonical" value per item so a deep-equal check reflects real
// drift, not serialization quirks (key order, a re-added `<?php` tag, a rendered-HTML field
// that changes on every read). `dirKind` is how the local base directory is resolved. `dir` is
// passed to every `remote` call (not just `local`'s) so a provider whose remote endpoint has no
// notion of "everything" (options: no bulk value listing, by design) can read the locally
// tracked id set to know what to compare; every other provider's remote endpoint already
// returns its full inventory and ignores this argument.
//
// `local` takes the site it is compared against when the files alone don't say what the site
// would store (ACF fills in its defaults on save): that provider asks the site to normalize them.
export type ResourceStateProvider = {
  dirKind: ResourceDirKind
  // The extension of one item's file (`.php` for api/foo.php), when the resource has one: tells
  // which exclude globs name a site-only item. Unset, every resource file extension is tried.
  fileExtension?: string
  // The file one item's id is read from, relative to the resource directory, when the id is not
  // that path without its extension (a menu's `menu/<slug>`). Undefined: no file can be told.
  fileName?(id: string): string | undefined
  // The key a pull records in last-seen for one item, when it is not the id: a pull matches its
  // files by name, so a menu's `menu/<slug>` is recorded as `<slug>`. Unset, the id itself.
  lastSeenKey?(id: string): string
  local(dir: string, onWarn: (message: string) => void, wp?: WpClient): Promise<ResourceState>
  // Rewrites the local state so it reads like the site's where the files leave a decision to the
  // site (options: an "auto" autoload). Only for a comparison of the local files against the site
  // (diff, push preview, outside-edit check), never for snapshots or two-site comparisons, which
  // must keep what each site reports.
  matchSite?(local: ResourceState, remote: ResourceState): ResourceState
  // `ids`: items to read even when no local file names them (a rollback's snapshot). Only for a
  // provider that reads what `dir` tracks, the others return their full inventory anyway.
  remote(wp: WpClient, onWarn: (message: string) => void, dir: string, ids?: string[]): Promise<ResourceState>
  resource: string
  title: string
}
