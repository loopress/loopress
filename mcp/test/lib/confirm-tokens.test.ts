import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {consumeConfirmation, createConfirmation} from '../../src/lib/confirm-tokens.js'
import {removeSnapshot} from '../../src/lib/snapshot.js'

vi.mock('../../src/lib/snapshot.js', () => ({createSnapshot: vi.fn(), removeSnapshot: vi.fn()}))

const mockedRemoveSnapshot = vi.mocked(removeSnapshot)
const SNAP = '/tmp/loopress-mcp-test-snapshot'
const FINGERPRINT = 'fp-1'

describe('confirm-tokens', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockedRemoveSnapshot.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('round-trips the args, snapshot dir, and preview fingerprint stored at creation time', () => {
    const {confirmation} = createConfirmation('snippet_push', ['snippet', 'push'], SNAP, FINGERPRINT)

    const consumed = consumeConfirmation('snippet_push', confirmation)

    expect(consumed).toEqual({args: ['snippet', 'push'], ok: true, previewFingerprint: FINGERPRINT, snapshotDir: SNAP})
  })

  it('rejects an unknown token', () => {
    const consumed = consumeConfirmation('snippet_push', 'not-a-real-token')

    expect(consumed.ok).toBe(false)
    if (!consumed.ok) expect(consumed.error.name).toBe('INVALID_CONFIRM_TOKEN')
  })

  it('is single-use: a second consume of the same token fails even though the first succeeded', () => {
    const {confirmation} = createConfirmation('snippet_push', ['snippet', 'push'], SNAP, FINGERPRINT)

    consumeConfirmation('snippet_push', confirmation)
    const second = consumeConfirmation('snippet_push', confirmation)

    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.error.name).toBe('INVALID_CONFIRM_TOKEN')
  })

  it('rejects a token consumed for a different tool than it was issued for, and drops its snapshot', () => {
    const {confirmation} = createConfirmation('snippet_push', ['snippet', 'push'], SNAP, FINGERPRINT)

    const consumed = consumeConfirmation('form_push', confirmation)

    expect(consumed.ok).toBe(false)
    if (!consumed.ok) expect(consumed.error.name).toBe('INVALID_CONFIRM_TOKEN')
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('rejects a token past its TTL and drops its snapshot', () => {
    const {confirmation} = createConfirmation('snippet_push', ['snippet', 'push'], SNAP, FINGERPRINT)

    vi.advanceTimersByTime(5 * 60 * 1000 + 1)
    const consumed = consumeConfirmation('snippet_push', confirmation)

    expect(consumed.ok).toBe(false)
    if (!consumed.ok) expect(consumed.error.name).toBe('CONFIRM_TOKEN_EXPIRED')
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith(SNAP)
  })

  it('accepts a token right up to its TTL boundary', () => {
    const {confirmation} = createConfirmation('snippet_push', ['snippet', 'push'], SNAP, FINGERPRINT)

    vi.advanceTimersByTime(5 * 60 * 1000)
    const consumed = consumeConfirmation('snippet_push', confirmation)

    expect(consumed.ok).toBe(true)
  })

  it('prunes expired entries on the next create, dropping their snapshots', () => {
    const {confirmation: stale} = createConfirmation('snippet_push', ['snippet', 'push'], '/tmp/stale-snap', FINGERPRINT)

    vi.advanceTimersByTime(5 * 60 * 1000 + 1)
    createConfirmation('form_push', ['form', 'push'], SNAP, FINGERPRINT)

    expect(mockedRemoveSnapshot).toHaveBeenCalledWith('/tmp/stale-snap')
    // The stale entry is gone from the store entirely: consuming it now looks unknown.
    expect(consumeConfirmation('snippet_push', stale).ok).toBe(false)
  })

  it('caps the number of pending previews, evicting the oldest and its snapshot once full', () => {
    const tokens: string[] = []
    for (let i = 0; i < 101; i++) {
      tokens.push(createConfirmation('snippet_push', ['snippet', 'push', String(i)], `/tmp/snap-${i}`, FINGERPRINT).confirmation)
    }

    const [firstToken, secondToken] = tokens

    expect(consumeConfirmation('snippet_push', firstToken).ok).toBe(false)
    expect(mockedRemoveSnapshot).toHaveBeenCalledWith('/tmp/snap-0')
    // Only the oldest: the next one can still be confirmed.
    expect(consumeConfirmation('snippet_push', secondToken).ok).toBe(true)
  })
})
