import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterAll, beforeAll, describe, expect, it} from 'vitest'

import {
  MARKER,
  parseAnswerLines,
  remoteCommand,
  shellQuote,
  SshSession,
  SshTransportError,
} from '../../src/lib/ssh-transport.js'
import {formatWpError, isFirewallBlock, isForbiddenError, isNotFoundError, WpClient} from '../../src/lib/wp-client.js'

// A fake `ssh` on PATH: answers like `wp loopress serve` (or `request`), driven by the path.
// `noise` prints junk first, `recycle/*` answers with recycle and exits, `die` exits mid-session.
const FAKE_SSH = String.raw`#!/usr/bin/env node
const fs = require('fs')
const log = process.env.FAKE_SSH_LOG
if (log) fs.appendFileSync(log, 'spawn\n')
const remote = process.argv[process.argv.length - 1]
const M = '\u001E'
const out = (o) => process.stdout.write(M + JSON.stringify(o) + '\n')
const answer = (m) => {
  const p = m.path
  if (p.startsWith('missing')) return {status: 404, body: JSON.stringify({code: 'rest_no_route', message: 'No route'})}
  if (p.startsWith('firewall')) return {status: 403, body: '<html>blocked</html>'}
  if (p.startsWith('refused')) return {status: 403, body: JSON.stringify({error: 'Protected option'})}
  return {status: 200, body: JSON.stringify({echo: p, method: m.method, body: m.body})}
}
if (remote.includes(' loopress request ')) {
  const [, method, path] = remote.match(/loopress request (\w+) '([^']*)'/)
  out(answer({method, path, body: null}))
  process.exit(0)
}
process.stdout.write('PHP Notice: something printed on stdout\n')
out({ready: true, protocol: 1})
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let i
  while ((i = buf.indexOf('\n')) !== -1) {
    const m = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    if (m.path === 'die') { process.stderr.write('Connection closed by remote host\n'); process.exit(255) }
    const recycle = m.path.startsWith('recycle')
    out({id: m.id, ...answer(m), total: null, recycle})
    if (recycle) process.exit(0)
  }
})
`

let dir: string
let originalPath: string | undefined

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'lps-ssh-'))
  writeFileSync(join(dir, 'ssh'), FAKE_SSH)
  chmodSync(join(dir, 'ssh'), 0o755)
  originalPath = process.env.PATH
  process.env.PATH = `${dir}:${originalPath}`
})

afterAll(() => {
  process.env.PATH = originalPath
  rmSync(dir, {force: true, recursive: true})
})

const env = {host: 'example', path: '/var/www/html', user: 'admin'}

describe('shellQuote / remoteCommand', () => {
  it('quotes for a POSIX shell, single quotes included', () => {
    expect(shellQuote("it's")).toBe(String.raw`'it'\''s'`)
  })

  it('builds the serve, request and php commands', () => {
    expect(remoteCommand(env)).toBe("wp --path='/var/www/html' --user='admin' loopress serve")
    expect(remoteCommand({...env, wp: '/usr/bin/wp'}, {method: 'post', path: 'loopress/v1/x?a=1', withBody: true})).toBe(
      "/usr/bin/wp --path='/var/www/html' --user='admin' loopress request POST 'loopress/v1/x?a=1' --body",
    )
    expect(remoteCommand({...env, mode: 'php'})).toMatch(/^php -r '.*wp-load\.php.*' -- '\/var\/www\/html' 'admin'$/)
  })
})

describe('parseAnswerLines', () => {
  it('keeps the marked lines only', () => {
    expect(parseAnswerLines(`Warning: x\n${MARKER}{"id":1}\nnoise`)).toEqual([{id: 1}])
  })
})

describe('SshSession', () => {
  it('answers pipelined requests in one process, ignoring what else is printed', async () => {
    const log = join(dir, 'spawn-1.log')
    process.env.FAKE_SSH_LOG = log
    const session = new SshSession(env)
    const answers = await Promise.all([
      session.send('get', 'a', undefined, 5000),
      session.send('post', 'b', {x: 1}, 5000),
    ])
    session.close()
    expect(answers.map((a) => JSON.parse(a.body))).toEqual([
      {body: null, echo: 'a', method: 'GET'},
      {body: {x: 1}, echo: 'b', method: 'POST'},
    ])
    expect(readFileSync(log, 'utf8')).toBe('spawn\n')
  })

  it('sends what a recycled server did not answer to a fresh one', async () => {
    const log = join(dir, 'spawn-2.log')
    process.env.FAKE_SSH_LOG = log
    const session = new SshSession(env)
    const [first, second] = await Promise.all([
      session.send('put', 'recycle/plugin', {}, 5000),
      session.send('get', 'after', undefined, 5000),
    ])
    session.close()
    expect(first?.statusCode).toBe(200)
    expect(JSON.parse(second?.body ?? '')).toMatchObject({echo: 'after'})
    expect(readFileSync(log, 'utf8')).toBe('spawn\nspawn\n')
  })

  it('rejects with the SSH error when the session dies', async () => {
    const session = new SshSession(env)
    await expect(session.send('get', 'die', undefined, 5000)).rejects.toThrow(SshTransportError)
    await expect(new SshSession(env).send('get', 'die', undefined, 5000)).rejects.toThrow(/Connection closed by remote host/)
  })
})

describe('WpClient over SSH', () => {
  const sshEnv = {name: 'production', ssh: env, type: 'production'}

  it('returns the parsed body, no Application Password and no HTTPS needed', async () => {
    const wp = new WpClient('https://example.com', '', sshEnv)
    await expect(wp.get('loopress/v1/capabilities')).resolves.toMatchObject({echo: 'loopress/v1/capabilities', method: 'GET'})
  })

  it('keeps the error helpers working: 404, firewall 403, Loopress refusal', async () => {
    for (const mode of ['serve', 'request'] as const) {
      const wp = new WpClient('https://example.com', '', {...sshEnv, ssh: {...env, mode}})
      const missing = await wp.get('missing/route').catch((error: unknown) => error)
      expect(isNotFoundError(missing)).toBe(true)
      expect((missing as Error).message).toBe(
        'Endpoint not found (404) on https://example.com/wp-json/missing/route. Is the required plugin installed and up to date on the site?',
      )
      const firewall = await wp.get('firewall').catch((error: unknown) => error)
      expect(isForbiddenError(firewall) && isFirewallBlock(firewall)).toBe(true)
      const refused = await wp.get('refused').catch((error: unknown) => error)
      expect((refused as Error).message).toBe('Request refused (403) on https://example.com/wp-json/refused: Protected option')
    }
  })

  it('shares one session between the clients of one CLI process (lps push runs one per resource)', async () => {
    const log = join(dir, 'spawn-shared.log')
    process.env.FAKE_SSH_LOG = log
    const shared = {...sshEnv, ssh: {...env, path: '/srv/shared'}}
    await new WpClient('https://example.com', '', shared).get('a')
    await new WpClient('https://example.com', '', shared).get('b')
    expect(readFileSync(log, 'utf8')).toBe('spawn\n')
  })

  it('formats an SSH failure without a status', async () => {
    const error = await new WpClient('https://example.com', '', sshEnv).get('die').catch((error_: unknown) => error_)
    expect((error as Error).message).toMatch(/^Request to https:\/\/example.com\/wp-json\/die failed: SSH session to example ended/)
    expect(formatWpError((error as Error).cause, 'x')).toMatch(/SSH session/)
  })
})
