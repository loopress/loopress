import {ux} from '@oclif/core'
import {afterEach, assert, beforeEach, describe, expect, it, vi} from 'vitest'

import List from '../../../src/commands/option/list.js'
import {withSpinner} from '../../../src/render/spinner.js'
import {fakeOclifConfig, silenceLogs} from '../../helpers/oclif.js'

vi.mock('../../../src/render/spinner.js', () => ({
  withSpinner: vi.fn(async (_message: string, work: () => Promise<unknown>) => work()),
}))

type ListWithWpClient = {wpClient: {get: ReturnType<typeof vi.fn>}}

function makeCmd(argv: string[]) {
  const cmd = new List(argv, fakeOclifConfig)
  const logs = silenceLogs(cmd)
  return {cmd, logs}
}

// Column widths now stretch to fill the terminal (see list.ts), so their exact character count
// varies with the test environment's fallback width; trimming per cell instead of asserting a
// fixed-width block keeps these tests independent of that.
function rowCells(line: string): string[] {
  return line
    .split('│')
    .slice(1, -1)
    .map((cell) => cell.trim())
}

function tableRows(logs: ReturnType<typeof silenceLogs>): string[] {
  const table = logs.log.mock.calls.map((call) => String(call[0])).find((line) => line.includes('┌'))
  return (table ?? '').split('\n').filter((line) => line.includes('│'))
}

describe('option list', () => {
  beforeEach(() => {
    vi.mocked(withSpinner).mockClear()
  })

  it('fetches the options endpoint and renders name/autoload/core/source/plugin as a bordered table, never the value', async () => {
    const {cmd, logs} = makeCmd([])
    const get = vi.fn().mockResolvedValueOnce([
      {autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null},
      {autoload: 'no', confirmed: false, core: false, guess: null, name: 'wpseo_titles', pluginName: null},
      {
        autoload: 'auto',
        confirmed: false,
        core: false,
        guess: 'code-snippets',
        name: 'code_snippets_settings',
        pluginName: 'Code Snippets',
      },
      {autoload: 'auto', confirmed: true, core: false, guess: 'rank-math', name: 'rank_math_version', pluginName: 'Rank Math SEO'},
    ])
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    await cmd.run()

    expect(get).toHaveBeenCalledWith('loopress/v1/options')
    expect(logs.log).toHaveBeenCalledWith('Found 4 options:\n')

    const [header, blognameRow, wpseoRow, codeSnippetsRow, rankMathRow] = tableRows(logs)
    assert(header && blognameRow && wpseoRow && codeSnippetsRow && rankMathRow)
    expect(rowCells(header)).toEqual(['NAME', 'AUTOLOAD', 'CORE', 'SOURCE?', 'PLUGIN'])
    expect(rowCells(blognameRow)).toEqual(['blogname', 'yes', 'yes', '', ''])
    expect(rowCells(wpseoRow)).toEqual(['wpseo_titles', 'no', '', '', ''])
    // Unconfirmed guess keeps the "?"; a confirmed one (rank-math, from the always-on scan) drops
    // it, a visible confidence difference the user asked for. PLUGIN is just a label for whichever
    // slug SOURCE? shows, no "?" of its own either way.
    expect(rowCells(codeSnippetsRow)).toEqual(['code_snippets_settings', 'auto', '', 'code-snippets?', 'Code Snippets'])
    expect(rowCells(rankMathRow)).toEqual(['rank_math_version', 'auto', '', 'rank-math', 'Rank Math SEO'])
  })

  it('prints a legend explaining confirmed/guessed before the table, including CORE unless --no-core', async () => {
    const {cmd, logs} = makeCmd([])
    const get = vi
      .fn()
      .mockResolvedValueOnce([{autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null}])
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('■ confirmed   ■ guessed, unconfirmed (?)   ■ WordPress core')
  })

  it('omits the CORE swatch from the legend under --no-core', async () => {
    const {cmd, logs} = makeCmd(['--no-core'])
    const get = vi
      .fn()
      .mockResolvedValueOnce([{autoload: 'auto', confirmed: false, core: false, guess: null, name: 'my_plugin_setting', pluginName: null}])
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('■ confirmed   ■ guessed, unconfirmed (?)')
  })

  it('shows a spinner while fetching, and still surfaces a failed request', async () => {
    const {cmd} = makeCmd([])
    const get = vi.fn().mockRejectedValueOnce(new Error('boom'))
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    await expect(cmd.run()).rejects.toThrow('boom')

    expect(withSpinner).toHaveBeenCalledWith('Fetching and verifying options', expect.any(Function))
  })

  // Found live against a real site: a plugin (WPForms) writes filesystem paths into an option
  // name, ~140 chars, which would otherwise stretch the whole NAME column to match that outlier.
  it('truncates a pathologically long name so it does not blow up the column width', async () => {
    const {cmd, logs} = makeCmd([])
    const longName = `_wpforms_transient_wpforms_${'/segment'.repeat(15)}`
    const get = vi
      .fn()
      .mockResolvedValueOnce([{autoload: 'on', confirmed: false, core: false, guess: null, name: longName, pluginName: null}])
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    await cmd.run()

    const [, dataRow] = tableRows(logs)
    assert(dataRow)
    const nameCell = rowCells(dataRow)[0]
    expect(nameCell?.endsWith('…')).toBe(true)
    expect(nameCell?.length).toBeLessThan(longName.length)
  })

  // Piped/redirected output (and this test itself) has no real TTY: without the $COLUMNS
  // fallback the command adds, tty-table assumes an 80-column terminal and wraps every cell of
  // a table this wide into broken multi-line rows instead of rendering it on one line each.
  it('does not wrap rows onto multiple lines when there is no real terminal width available', async () => {
    const {cmd, logs} = makeCmd([])
    const get = vi
      .fn()
      .mockResolvedValueOnce([{autoload: 'yes', confirmed: false, core: false, guess: null, name: 'blogname', pluginName: null}])
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    await cmd.run()

    const table = logs.log.mock.calls.map((call) => String(call[0])).find((line) => line.includes('blogname'))
    const dataRows = (table ?? '').split('\n').filter((line) => line.includes('│'))
    // One header row and one data row: a wrapped cell would split either into two lines instead.
    expect(dataRows).toHaveLength(2)
  })

  it('--no-core hides core rows and the CORE column from both the table and the returned/--json result', async () => {
    const {cmd, logs} = makeCmd(['--no-core'])
    const options = [
      {autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null},
      {autoload: 'auto', confirmed: false, core: false, guess: null, name: 'my_plugin_setting', pluginName: null},
    ]
    const get = vi.fn().mockResolvedValueOnce(options)
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    const result = await cmd.run()

    expect(result).toEqual([options[1]])
    const table = logs.log.mock.calls.map((call) => String(call[0])).find((line) => line.includes('NAME'))
    expect(table).not.toContain('blogname')
    expect(table).toContain('my_plugin_setting')
    expect(table).not.toContain('CORE')
  })

  describe('--plugin', () => {
    const options = [
      {autoload: 'yes', confirmed: true, core: false, guess: 'woocommerce', name: 'woocommerce_currency', pluginName: 'WooCommerce'},
      {autoload: 'yes', confirmed: false, core: false, guess: 'woocommerce', name: 'wc_guessed', pluginName: 'WooCommerce'},
      {autoload: 'yes', confirmed: true, core: false, guess: 'wordpress-seo', name: 'wpseo_titles', pluginName: 'Yoast SEO'},
      {autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null},
    ]

    it('keeps only the options guessed from that plugin, unconfirmed guesses included', async () => {
      const {cmd} = makeCmd(['--plugin', 'woocommerce'])
      ;(cmd as unknown as ListWithWpClient).wpClient = {get: vi.fn().mockResolvedValueOnce(options)}

      const result = await cmd.run()

      expect(result.map((option) => option.name)).toEqual(['woocommerce_currency', 'wc_guessed'])
    })

    it('prints "No options found" when no guess matches', async () => {
      const {cmd, logs} = makeCmd(['--plugin', 'nope'])
      ;(cmd as unknown as ListWithWpClient).wpClient = {get: vi.fn().mockResolvedValueOnce(options)}

      expect(await cmd.run()).toEqual([])
      expect(logs.log).toHaveBeenCalledWith('No options found')
    })
  })

  it('prints "No options found" when there are none', async () => {
    const {cmd, logs} = makeCmd([])
    const get = vi.fn().mockResolvedValueOnce([])
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    await cmd.run()

    expect(logs.log).toHaveBeenCalledWith('No options found')
  })

  it('returns the raw list so oclif can print it as JSON under --json', async () => {
    const {cmd} = makeCmd(['--json'])
    const names = [{autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null}]
    const get = vi.fn().mockResolvedValueOnce(names)
    ;(cmd as unknown as ListWithWpClient).wpClient = {get}

    const result = await cmd.run()

    expect(result).toEqual(names)
  })

  it('counts the options and titles the columns, CORE only when shown', async () => {
    const rows = [{autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null}]
    const withCore = makeCmd([])
    ;(withCore.cmd as unknown as ListWithWpClient).wpClient = {get: vi.fn().mockResolvedValueOnce(rows)}
    await withCore.cmd.run()
    const withoutCore = makeCmd(['--no-core'])
    ;(withoutCore.cmd as unknown as ListWithWpClient).wpClient = {get: vi.fn().mockResolvedValueOnce([{...rows[0], core: false}])}
    await withoutCore.cmd.run()

    expect(withCore.logs.log).toHaveBeenCalledWith('Found 1 option:\n')
    expect(rowCells(tableRows(withCore.logs)[0] ?? '')).toEqual(['NAME', 'AUTOLOAD', 'CORE', 'SOURCE?', 'PLUGIN'])
    expect(rowCells(tableRows(withoutCore.logs)[0] ?? '')).toEqual(['NAME', 'AUTOLOAD', 'SOURCE?', 'PLUGIN'])
  })

  it('marks an unconfirmed guess with a question mark and a confirmed one without', async () => {
    const {cmd, logs} = makeCmd([])
    ;(cmd as unknown as ListWithWpClient).wpClient = {
      get: vi.fn().mockResolvedValueOnce([
        {autoload: 'no', confirmed: false, core: false, guess: 'seo', name: 'a_opt', pluginName: 'SEO'},
        {autoload: 'no', confirmed: true, core: false, guess: 'forms', name: 'b_opt', pluginName: 'Forms'},
      ]),
    }

    await cmd.run()

    const [, a, b] = tableRows(logs)
    expect(rowCells(a ?? '')).toEqual(['a_opt', 'no', '', 'seo?', 'SEO'])
    expect(rowCells(b ?? '')).toEqual(['b_opt', 'no', '', 'forms', 'Forms'])
  })

  describe('table width', () => {
    const option = {autoload: 'yes', confirmed: false, core: false, guess: null, name: 'blogname', pluginName: null}
    let previous: string | undefined

    beforeEach(() => {
      previous = process.env.COLUMNS
    })

    afterEach(() => {
      if (previous === undefined) delete process.env.COLUMNS
      else process.env.COLUMNS = previous
    })

    function stubStdoutColumns(columns: number | undefined): void {
      Object.defineProperty(process.stdout, 'columns', {configurable: true, value: columns, writable: true})
    }

    async function tableWidth(argv: string[] = []): Promise<number> {
      const {cmd, logs} = makeCmd(argv)
      ;(cmd as unknown as ListWithWpClient).wpClient = {get: vi.fn().mockResolvedValueOnce([option])}
      await cmd.run()
      return Math.max(...tableRows(logs).map((line) => line.length))
    }

    it('fills a wide fallback width without a terminal, and leaves no COLUMNS behind', async () => {
      delete process.env.COLUMNS

      const width = await tableWidth()

      expect(width).toBeGreaterThan(250)
      expect(width).toBeLessThanOrEqual(300)
      expect(process.env.COLUMNS).toBeUndefined()
    })

    it.each([
      [[], '120', 114],
      [['--no-core'], '120', 116],
      [[], '200', 197],
      [['--no-core'], '200', 196],
    ])('fills a COLUMNS set without a terminal exactly (%j, %s columns)', async (argv, columns, expected) => {
      process.env.COLUMNS = columns

      expect(await tableWidth(argv)).toBe(expected)
    })

    it('sizes against a real terminal, leaving COLUMNS unset', async () => {
      delete process.env.COLUMNS
      stubStdoutColumns(100)

      try {
        expect(await tableWidth()).toBe(96)
        expect(process.env.COLUMNS).toBeUndefined()
      } finally {
        stubStdoutColumns(undefined)
      }
    })

    it('treats a terminal of 0 columns as no terminal', async () => {
      delete process.env.COLUMNS
      stubStdoutColumns(0)

      try {
        expect(await tableWidth()).toBeGreaterThan(250)
      } finally {
        stubStdoutColumns(undefined)
      }
    })

    it.each([[[]], [['--no-core']]])('keeps a COLUMNS set without a terminal (%j)', async (argv) => {
      process.env.COLUMNS = '120'

      expect(await tableWidth(argv)).toBeLessThanOrEqual(120)
      expect(process.env.COLUMNS).toBe('120')
    })
  })

  describe('colors', () => {
    beforeEach(() => {
      vi.spyOn(ux, 'colorize').mockImplementation((color, text) => `<${String(color)}>${text}</${String(color)}>`)
    })

    afterEach(() => {
      vi.mocked(ux.colorize).mockRestore()
    })

    async function rows(options: unknown[], argv: string[] = []) {
      const {cmd, logs} = makeCmd(argv)
      ;(cmd as unknown as ListWithWpClient).wpClient = {get: vi.fn().mockResolvedValueOnce(options)}
      await cmd.run()
      return {logs, rows: tableRows(logs).slice(1).map((line) => rowCells(line))}
    }

    it('colors the legend swatches green, yellow and cyan, three spaces apart', async () => {
      const {logs} = await rows([{autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null}])

      expect(logs.log.mock.calls.map((call) => call[0]).slice(1, 3)).toEqual([
        '<green>■</green> confirmed   <yellow>■</yellow> guessed, unconfirmed (?)   <cyan>■</cyan> WordPress core',
        '',
      ])
    })

    it('colors CORE cyan, a confirmed source green, an unconfirmed one yellow, and a plugin with no guess not at all', async () => {
      const {rows: cells} = await rows([
        {autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null},
        {autoload: 'no', confirmed: true, core: false, guess: 'forms', name: 'b_opt', pluginName: 'Forms'},
        {autoload: 'no', confirmed: false, core: false, guess: 'seo', name: 'c_opt', pluginName: 'SEO'},
        {autoload: 'no', confirmed: true, core: false, guess: null, name: 'd_opt', pluginName: 'Label'},
      ])

      expect(cells).toEqual([
        ['blogname', 'yes', '<cyan>yes</cyan>', '', ''],
        ['b_opt', 'no', '', '<green>forms</green>', '<green>Forms</green>'],
        ['c_opt', 'no', '', '<yellow>seo?</yellow>', '<yellow>SEO</yellow>'],
        ['d_opt', 'no', '', '', 'Label'],
      ])
    })
  })

  it('left-aligns every header and cell, and separates only the header from the rows', async () => {
    const {cmd, logs} = makeCmd([])
    ;(cmd as unknown as ListWithWpClient).wpClient = {
      get: vi.fn().mockResolvedValueOnce([
        {autoload: 'yes', confirmed: false, core: true, guess: null, name: 'blogname', pluginName: null},
        {autoload: 'no', confirmed: false, core: false, guess: 'seo', name: 'a_opt', pluginName: 'SEO'},
      ]),
    }

    await cmd.run()

    const table = String(logs.log.mock.calls.map((call) => call[0]).find((line) => String(line).includes('┌')))
    const lines = table.split('\n')
    expect(lines.filter((line) => line.includes('├'))).toHaveLength(1)
    const cells = lines.flatMap((line) => (line.includes('│') ? line.split('│').slice(1, -1) : [])).filter((cell) => cell.trim() !== '')
    expect(cells.length).toBeGreaterThan(0)
    expect(cells.filter((cell) => !/^ \S/u.test(cell))).toEqual([])
  })
})
