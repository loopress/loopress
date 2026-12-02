import {type WpClient} from './wp-client.js'

// A library of the site's composer.json whose classes another copy serves (another plugin's
// vendor/, most of the time), as reported by loopress/v1/composer/diagnostics.
export type LibraryCollision = {
  class: string
  file: string
  owner: string
  ownerVersion: null | string
  package: string
  version: string
}

function isCollision(value: unknown): value is LibraryCollision {
  if (typeof value !== 'object' || value === null) return false
  return ['class', 'file', 'owner', 'package', 'version'].every((key) => typeof Reflect.get(value, key) === 'string')
}

// Best effort: null when the check could not run, a plugin from before it (no `collisions`
// field), Loopress Light (no Composer) or an unreachable endpoint. A warning, never a reason to
// fail a push.
export async function fetchLibraryCollisions(wp: Pick<WpClient, 'get'>): Promise<LibraryCollision[] | null> {
  try {
    const diagnostics = await wp.get<{collisions?: unknown}>('loopress/v1/composer/diagnostics')
    return Array.isArray(diagnostics.collisions) ? diagnostics.collisions.filter((entry) => isCollision(entry)) : null
  } catch {
    return null
  }
}

export function formatLibraryCollision({class: className, file, owner, ownerVersion, package: name, version}: LibraryCollision): string {
  return `${name} ${version}: ${className} is served by ${owner} (${ownerVersion ?? 'unknown version'}, ${file}), so your hooks and routes run that copy.`
}

export const LIBRARY_COLLISION_HINT =
  `Require a version range both accept, or see "Other plugins' copies of a library" in the Composer documentation.`
