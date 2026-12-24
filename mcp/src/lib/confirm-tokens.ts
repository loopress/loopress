import {randomUUID} from 'node:crypto'

import {removeSnapshot} from './snapshot.js'

const TTL_MS = 5 * 60 * 1000

// ponytail: an abandoned preview (an agent that never calls back with the token) would
// otherwise sit in the Map until the process restarts. Hard cap, not a real LRU cache.
const MAX_PENDING = 100

interface PendingConfirmation {
  args: string[]
  expiresAt: number
  // Fingerprint of the preview's own --dry-run output, so a confirmed call can tell whether
  // re-running that same dry-run right now would say something different (see mutating-tool.ts).
  previewFingerprint: string
  // Frozen copy of the working tree taken at preview time; the apply runs from here (F28).
  snapshotDir: string
  tool: string
  // The site the preview named: the confirmed call goes there or nowhere.
  url: string | undefined
}

// ponytail: single in-memory Map, fine for one stdio server serving one client per process;
// a shared/clustered MCP server would need external storage instead.
const pending = new Map<string, PendingConfirmation>()

function discard(token: string, entry: PendingConfirmation): void {
  removeSnapshot(entry.snapshotDir)
  pending.delete(token)
}

function pruneExpired(): void {
  const now = Date.now()
  for (const [token, entry] of pending) {
    if (now > entry.expiresAt) discard(token, entry)
  }
}

export function createConfirmation(
  tool: string,
  args: string[],
  snapshotDir: string,
  previewFingerprint: string,
  url?: string,
): {confirmation: string; expiresAt: string} {
  pruneExpired()

  // Still at capacity after pruning (a burst of previews nobody confirmed): evict the oldest
  // rather than fail this preview call. Maps preserve insertion order, so the first key is it.
  if (pending.size >= MAX_PENDING) {
    const oldest = pending.entries().next().value
    if (oldest !== undefined) discard(oldest[0], oldest[1])
  }

  const confirmation = randomUUID()
  const expiresAt = Date.now() + TTL_MS
  pending.set(confirmation, {args, expiresAt, previewFingerprint, snapshotDir, tool, url})
  return {confirmation, expiresAt: new Date(expiresAt).toISOString()}
}

export type ConsumeResult =
  | {args: string[]; ok: true; previewFingerprint: string; snapshotDir: string; url: string | undefined}
  | {error: {message: string; name: string}; ok: false}

// Single-use: deleted on lookup regardless of outcome, so a replayed token always fails on the
// second attempt even if the first attempt itself failed validation.
export function consumeConfirmation(tool: string, confirmation: string): ConsumeResult {
  const entry = pending.get(confirmation)
  pending.delete(confirmation)

  if (!entry) {
    return {
      error: {
        message: 'Unknown or already-used confirmation. Call the tool again without one for a fresh preview.',
        name: 'INVALID_CONFIRM_TOKEN',
      },
      ok: false,
    }
  }

  // Any path that will not run: drop the snapshot now rather than wait for the TTL sweep.
  if (entry.tool !== tool) {
    removeSnapshot(entry.snapshotDir)
    return {
      error: {message: `confirmation was issued for "${entry.tool}", not "${tool}".`, name: 'INVALID_CONFIRM_TOKEN'},
      ok: false,
    }
  }

  if (Date.now() > entry.expiresAt) {
    removeSnapshot(entry.snapshotDir)
    return {
      error: {
        message: 'confirmation has expired. Call the tool again without one for a fresh preview.',
        name: 'CONFIRM_TOKEN_EXPIRED',
      },
      ok: false,
    }
  }

  return {args: entry.args, ok: true, previewFingerprint: entry.previewFingerprint, snapshotDir: entry.snapshotDir, url: entry.url}
}
