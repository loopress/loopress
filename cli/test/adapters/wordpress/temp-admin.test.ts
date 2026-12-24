import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http'
import {type AddressInfo} from 'node:net'
import {afterEach, describe, expect, it} from 'vitest'

import {createTempAdmin, deleteTempAdmin, findTempAdmins, sweepTempAdmins} from '../../../src/adapters/wordpress/temp-admin.js'
import {WpClient} from '../../../src/adapters/wordpress/wp-client.js'

describe('createTempAdmin / deleteTempAdmin', () => {
  let server: Server | undefined

  afterEach(() => {
    server?.close()
    server = undefined
  })

  async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<WpClient> {
    server = createServer(handler)
    const listening = server
    await new Promise<void>((resolve) => {
      listening.listen(0, '127.0.0.1', resolve)
    })
    const {port} = server.address() as AddressInfo
    return new WpClient(`http://127.0.0.1:${port}`, 'user:pass', {name: 'local', type: 'local'})
  }

  it('creates an administrator with a generated username, password, and .invalid email', async () => {
    let seenBody = ''
    const wp = await serve((req, res) => {
      let raw = ''
      req.on('data', (chunk: Uint8Array) => {
        raw += chunk.toString()
      })
      req.on('end', () => {
        seenBody = raw
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({id: 42}))
      })
    })

    const admin = await createTempAdmin(wp)
    const payload = JSON.parse(seenBody)

    expect(admin.id).toBe(42)
    expect(admin.username).toMatch(/^lps-temp-[\da-z]+$/u)
    expect(admin.password.length).toBeGreaterThan(20)
    expect(payload).toEqual({
      email: `${admin.username}@lps-temp.invalid`,
      password: admin.password,
      roles: ['administrator'],
      username: admin.username,
    })
  })

  it('reassigns to the real user and deletes, then verifies the account is gone', async () => {
    const calls: string[] = []
    const wp = await serve((req, res) => {
      calls.push(`${req.method} ${req.url}`)
      if (req.url === '/wp-json/wp/v2/users/me') {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({id: 1}))
        return
      }

      if (req.method === 'DELETE') {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({deleted: true}))
        return
      }

      // Post-delete verification GET: the account should be gone.
      res.writeHead(404, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({code: 'rest_user_invalid_id'}))
    })

    await expect(deleteTempAdmin(wp, {id: 7, username: 'lps-temp-abc'})).resolves.toBeUndefined()

    expect(calls).toEqual([
      'GET /wp-json/wp/v2/users/me',
      'DELETE /wp-json/wp/v2/users/7?reassign=1&force=true',
      'GET /wp-json/wp/v2/users/7',
    ])
  })

  it('throws, naming the account, when the DELETE call itself fails', async () => {
    const wp = await serve((req, res) => {
      if (req.url === '/wp-json/wp/v2/users/me') {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({id: 1}))
        return
      }

      res.writeHead(500)
      res.end('{}')
    })

    await expect(deleteTempAdmin(wp, {id: 7, username: 'lps-temp-abc'})).rejects.toThrow(
      /lps-temp-abc.*id 7/u,
    )
  })

  it('throws, naming the account, when the caller cannot be looked up before the deletion', async () => {
    const wp = await serve((_req, res) => {
      res.writeHead(401)
      res.end('{}')
    })

    await expect(deleteTempAdmin(wp, {id: 7, username: 'lps-temp-abc'})).rejects.toThrow(
      /lps-temp-abc.*id 7/u,
    )
  })

  it('throws, naming the account, when the account still exists after deletion', async () => {
    const wp = await serve((req, res) => {
      if (req.url === '/wp-json/wp/v2/users/me') {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({id: 1}))
        return
      }

      // DELETE "succeeds" but a subsequent GET still finds the account (WP core reported
      // success without actually removing it, or hidden replication lag).
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({id: 7}))
    })

    await expect(deleteTempAdmin(wp, {id: 7, username: 'lps-temp-abc'})).rejects.toThrow(
      /still exists after deletion/u,
    )
  })

  describe('sweepTempAdmins', () => {
    const leftovers = [
      {email: 'lps-temp-abc@lps-temp.invalid', id: 7, username: 'lps-temp-abc'},
      {email: 'jane@acme.com', id: 8, username: 'lps-temp-jane'},
      // WordPress search also matches emails and display names: the prefix must be on the username.
      {email: 'x@lps-temp.invalid', id: 9, username: 'someone-lps-temp-'},
    ]

    it('deletes only accounts matching both the username prefix and the .invalid email', async () => {
      const calls: string[] = []
      const wp = await serve((req, res) => {
        calls.push(`${req.method} ${req.url}`)
        // Post-delete verification GET: the account is gone.
        let status = 404
        let body: unknown = {}
        if (req.url?.startsWith('/wp-json/wp/v2/users?')) {
          status = 200
          body = leftovers
        } else if (req.url === '/wp-json/wp/v2/users/me') {
          status = 200
          body = {id: 1}
        } else if (req.method === 'DELETE') {
          status = 200
          body = {deleted: true}
        }

        res.writeHead(status, {'Content-Type': 'application/json'})
        res.end(JSON.stringify(body))
      })

      await expect(sweepTempAdmins(wp)).resolves.toEqual(['lps-temp-abc'])
      expect(calls).toEqual([
        'GET /wp-json/wp/v2/users?context=edit&search=lps-temp-&per_page=100&page=1',
        'GET /wp-json/wp/v2/users/me',
        'DELETE /wp-json/wp/v2/users/7?reassign=1&force=true',
        'GET /wp-json/wp/v2/users/7',
      ])
    })

    it('reads every page of matches, not just the first 100', async () => {
      const humans = Array.from({length: 100}, (_, index) => ({email: `h${index}@acme.com`, id: 100 + index, username: `lps-temp-h${index}`}))
      const wp = await serve((req, res) => {
        res.writeHead(200, {'Content-Type': 'application/json'})
        const page = new URL(req.url ?? '', 'https://example.com').searchParams.get('page')
        res.end(JSON.stringify(page === '1' ? humans : [{email: 'lps-temp-p2@lps-temp.invalid', id: 7, username: 'lps-temp-p2'}]))
      })

      await expect(findTempAdmins(wp)).resolves.toEqual([{id: 7, username: 'lps-temp-p2'}])
    })

    it('returns an empty list and deletes nothing when no leftover exists', async () => {
      const calls: string[] = []
      const wp = await serve((req, res) => {
        calls.push(`${req.method} ${req.url}`)
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end('[]')
      })

      await expect(sweepTempAdmins(wp)).resolves.toEqual([])
      expect(calls).toHaveLength(1)
    })
  })
})
