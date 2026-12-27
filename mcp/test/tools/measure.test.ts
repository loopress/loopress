import {describe, expect, it, vi} from 'vitest'

const runLps = vi.hoisted(() => vi.fn())
vi.mock('../../src/lib/run-lps.js', () => ({runLps}))

const {registerMeasureTools} = await import('../../src/tools/measure.js')

type Result = {content: Array<{text: string}>; isError: boolean}

async function call(ok: boolean): Promise<Result> {
  runLps.mockResolvedValue({data: {ok}, ok: true})
  let handler!: (input: Record<string, unknown>) => Promise<Result>
  registerMeasureTools({
    registerTool(_name: string, _def: unknown, registered: typeof handler) {
      handler = registered
    },
  } as never)
  return handler({route: '/x'})
}

describe('measure', () => {
  it('flags a stopped batch as an error and keeps its report', async () => {
    const result = await call(false)
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toContain('"ok": false')
    expect((await call(true)).isError).toBe(false)
  })
})
