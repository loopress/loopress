import {describe, expect, it} from 'vitest'

import {type MeasureRun, median, parseServerTiming, restPath, summarize} from '../../src/core/measure.js'

const HEADER =
  'wp;dur=120.5;desc="request, 42 queries, 12.0MB peak", db;dur=8.1, http;dur=30.0;desc="1 outgoing calls", ' +
  'route-catalog;dur=90.0;desc="route catalog, v1 x1 total 95.0ms self 90.0ms 30 own queries db 6.5ms", ' +
  'boot;dur=5.0;desc="boot x1 total 5.0ms self 5.0ms 0 own queries"'

const run = (ms: number, queries: number, status = 200): MeasureRun => ({ms: ms + 10, status, timing: {code: [], ms, queries}})

describe('restPath', () => {
  it('takes a route with or without /wp-json, and keeps its query', () => {
    expect(restPath('/loopress-api/v1/catalog')).toBe('loopress-api/v1/catalog')
    expect(restPath('/wp-json/wp/v2/posts?per_page=50')).toBe('wp/v2/posts?per_page=50')
    expect(restPath('/x/v1/y?a=1;b=2')).toBe('x/v1/y?a=1;b=2')
    expect(restPath('/wp-jsonfoo')).toBe('wp-jsonfoo')
  })

  it.each([
    'https://evil.test/wp-json/x',
    '//evil.test/x',
    '/https://evil.test/x',
    '/HTTP://evil.test/x',
    '/http:evil.test/x',
    '/wp-json/https://evil.test/x',
    '/wp-json//evil.test/x',
    'wp/v2/posts',
    '/../wp-login.php',
    '/wp/v2/%2e%2e/%2E%2E/wp-admin',
    '/wp/v2/.%2e',
    '/wp/v2/..%2f..',
    String.raw`/wp\..\x`,
    '/wp/v2/.\n./x',
    '/wp/v2/posts/1?_method=DELETE',
    '/wp/v2/posts/1?a=1&%5Fmethod=DELETE',
    '/wp/v2/posts/1?.method=DELETE',
    '/wp/v2/posts/1?+_method=DELETE',
    '/wp/v2/posts/1?a=1;_method=DELETE',
  ])('refuses %j', (route) => {
    expect(() => restPath(route)).toThrow('Cannot measure')
  })

  it('does not quote the refused route', () => {
    expect(() => restPath('/x?token=s3cret&_method=DELETE')).toThrow(expect.not.objectContaining({message: expect.stringContaining('s3cret')}))
  })
})

describe('parseServerTiming', () => {
  it('reads the request, the SQL time and each piece of code', () => {
    expect(parseServerTiming(HEADER)).toEqual({
      code: [
        {calls: 1, dbMs: 6.5, label: 'route catalog, v1', queries: 30, selfMs: 90, totalMs: 95},
        {calls: 1, label: 'boot', queries: 0, selfMs: 5, totalMs: 5},
      ],
      dbMs: 8.1,
      ms: 120.5,
      queries: 42,
    })
  })

  it("reads nothing without the header, nor from a proxy's own one", () => {
    expect(parseServerTiming(undefined)).toBeUndefined()
    expect(parseServerTiming('cdn-cache; desc=HIT, edge;dur=3')).toBeUndefined()
  })
})

describe('summarize', () => {
  it('leaves the first request out of the median and the slowest', () => {
    expect(summarize([run(900, 80), run(100, 40), run(300, 42), run(200, 41)])).toMatchObject({
      measured: 3,
      medianMs: 200,
      queries: {max: 42, median: 41, min: 40},
      slowestMs: 300,
      source: 'server',
    })
  })

  it('keeps the only request, and the failed one alone', () => {
    expect(summarize([run(100, 4)])).toMatchObject({measured: 1, medianMs: 100})
    expect(summarize([run(100, 4), run(50, 2, 500)])).toMatchObject({measured: 1, medianMs: 50, queries: {median: 2}})
  })

  it('falls back to the time the CLI saw without the header', () => {
    expect(summarize([{ms: 500, status: 200}, {ms: 80, status: 200}])).toMatchObject({code: [], medianMs: 80, source: 'client'})
  })

  it('says when the header holds as many pieces of code as it can', () => {
    const piece = {calls: 1, label: 'a', queries: 0, selfMs: 1, totalMs: 1}
    const full = {ms: 1, status: 200, timing: {code: Array.from({length: 10}, (_, i) => ({...piece, label: `a${i}`})), ms: 1, queries: 0}}
    expect(summarize([full]).codeListFull).toBe(true)
    expect(summarize([run(1, 1)]).codeListFull).toBe(false)
  })

  it('counts the requests that report each piece of code', () => {
    const piece = {calls: 1, label: 'a', queries: 0, selfMs: 1, totalMs: 1}
    const withPiece = {ms: 1, status: 200, timing: {code: [piece], ms: 1, queries: 0}}
    expect(summarize([run(1, 1), withPiece, run(1, 1)]).code).toMatchObject([{label: 'a', requests: 1}])
  })

  it('takes the mean of the two middle values', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })
})
