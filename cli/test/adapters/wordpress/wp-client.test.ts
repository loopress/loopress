/* eslint-disable sonarjs/no-hardcoded-ip -- the host check is tested on literal addresses */
import {Buffer} from 'node:buffer'
import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http'
import {type AddressInfo} from 'node:net'
import {afterEach, describe, expect, it, vi} from 'vitest'

import {
  assertSecureSiteUrl,
  formatWpError,
  isApplicative404,
  isConflictCode,
  isFirewallBlock,
  isForbiddenError,
  isInvalidPageNumber,
  isLocalEnvironment,
  isLocalHost,
  isNotFoundError,
  isTimeoutError,
  unprocessableReason,
  WpClient,
} from '../../../src/adapters/wordpress/wp-client.js'

describe('isLocalEnvironment', () => {
  it('is true only for an environment of type "local", whatever its name', () => {
    expect(isLocalEnvironment({type: 'local'})).toBe(true)
    expect(isLocalEnvironment({type: 'production'})).toBe(false)
    expect(isLocalEnvironment({type: 'staging'})).toBe(false)
    expect(isLocalEnvironment({})).toBe(false)
    expect(isLocalEnvironment(undefined)).toBe(false)
  })
})

describe('assertSecureSiteUrl', () => {
  it('allows https for any environment and http only for the local one', () => {
    expect(() => { assertSecureSiteUrl('https://example.com', {name: 'production', type: 'production'}) }).not.toThrow()
    // Locality comes from the config, not the URL: a "local"-looking host is still refused over
    // http when the environment is not the local one.
    expect(() => { assertSecureSiteUrl('http://27-sep-night.local', {name: 'production', type: 'production'}) }).toThrow(/cleartext/iu)
    expect(() => { assertSecureSiteUrl('http://27-sep-night.local', {name: 'local', type: 'local'}) }).not.toThrow()
  })

  it('refuses http for a non-local environment (cleartext credentials)', () => {
    expect(() => { assertSecureSiteUrl('http://example.com', {name: 'staging', type: 'staging'}) }).toThrow(/cleartext/iu)
  })

  it('is enforced by the WpClient constructor', () => {
    expect(() => new WpClient('http://example.com', 'user:pw', {name: 'production', type: 'production'})).toThrow(/cleartext/iu)
  })
})

describe('WpClient', () => {
  let server: Server | undefined

  afterEach(() => {
    server?.close()
    server = undefined
  })

  async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{client: WpClient; siteUrl: string}> {
    server = createServer(handler)
    const listening = server
    await new Promise<void>((resolve) => {
      listening.listen(0, '127.0.0.1', resolve)
    })
    const {port} = server.address() as AddressInfo
    const siteUrl = `http://127.0.0.1:${port}`
    return {client: new WpClient(siteUrl, 'user:pass', {name: 'local', type: 'local'}), siteUrl}
  }

  it('never has more than six requests in flight to one site, whatever the pools and clients above it', async () => {
    let active = 0
    let peak = 0
    const {client, siteUrl} = await serve((req, res) => {
      peak = Math.max(peak, ++active)
      setTimeout(() => {
        active--
        // A refused request must give its slot back too.
        res.writeHead(req.url?.endsWith('/3') ? 404 : 200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify(req.url))
      }, 30)
    })
    const other = new WpClient(`${siteUrl}/`, 'user:pass', {name: 'local', type: 'local'})

    const pool = (wp: WpClient, name: string) => Array.from({length: 8}, async (_, i) => wp.get<string>(`${name}/${i}`).catch(() => 'refused'))
    const results = await Promise.all([...pool(client, 'acf'), ...pool(other, 'option'), client.probe('probe').then(({status}) => String(status))])

    expect(peak).toBe(6)
    expect(results[0]).toBe('/wp-json/acf/0')
    expect(results[3]).toBe('refused')
    expect(results[15]).toContain('/wp-json/option/7')
    expect(results[16]).toBe('200')
  })

  it('GETs a wp-json path with basic auth and parses the JSON response', async () => {
    let seenUrl = ''
    let seenAuth = ''
    let seenMethod = ''
    const {client} = await serve((req, res) => {
      seenUrl = req.url ?? ''
      seenAuth = req.headers.authorization ?? ''
      seenMethod = req.method ?? ''
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify([{slug: 'akismet'}]))
    })

    const result = await client.get<Array<{slug: string}>>('loopress/v1/plugins')

    expect(result).toEqual([{slug: 'akismet'}])
    expect(seenUrl).toBe('/wp-json/loopress/v1/plugins')
    expect(seenAuth).toBe(`Basic ${Buffer.from('user:pass').toString('base64')}`)
    expect(seenMethod).toBe('GET')
  })

  describe('with a child theme that answers 500', () => {
    const once = {retry: {limit: 0}}

    // `honors`: whether the plugin skips the child theme when asked to.
    async function brokenSite(honors = true) {
      const requests: string[] = []
      const {siteUrl} = await serve((req, res) => {
        const skips = req.headers['x-loopress-skip-child-theme'] === '1'
        requests.push(`${req.method} ${skips ? 'skip' : 'full'}`)
        const ok = skips && honors
        res.writeHead(ok ? 200 : 500, {'Content-Type': 'application/json'})
        res.end(JSON.stringify(ok ? {done: true} : {error: skips ? 'second' : 'first'}))
      })
      const onSkip = vi.fn<() => void>()
      return {onSkip, optedIn: new WpClient(siteUrl, 'user:pass', {type: 'local'}, onSkip), plain: new WpClient(siteUrl, 'user:pass', {type: 'local'}), requests}
    }

    it('sends a read again without the child theme, then skips it from the start, writes included', async () => {
      const {onSkip, optedIn, requests} = await brokenSite()

      await expect(optedIn.get('loopress/v1/child-theme', once)).resolves.toEqual({done: true})
      await expect(optedIn.put('loopress/v1/child-theme', {}, once)).resolves.toEqual({done: true})

      expect(requests).toEqual(['GET full', 'GET skip', 'PUT skip'])
      expect(onSkip).toHaveBeenCalledTimes(1)
    })

    it('never sends a write twice', async () => {
      const {onSkip, optedIn, requests} = await brokenSite()

      await expect(optedIn.put('loopress/v1/child-theme', {}, once)).rejects.toThrow('first')

      expect(requests).toEqual(['PUT full'])
      expect(onSkip).not.toHaveBeenCalled()
    })

    it('does not send the request again for a command that did not ask for it', async () => {
      const {plain, requests} = await brokenSite()

      await expect(plain.get('loopress/v1/menus', once)).rejects.toThrow('first')

      expect(requests).toEqual(['GET full'])
    })

    it('reports the first answer when skipping the child theme does not help', async () => {
      const {onSkip, optedIn} = await brokenSite(false)

      await expect(optedIn.get('loopress/v1/child-theme', once)).rejects.toThrow('first')

      expect(onSkip).not.toHaveBeenCalled()
    })
  })

  it('POSTs a JSON body', async () => {
    let seenBody = ''
    let seenMethod = ''
    const {client} = await serve((req, res) => {
      seenMethod = req.method ?? ''
      let raw = ''
      req.on('data', (chunk: Uint8Array) => {
        raw += chunk.toString()
      })
      req.on('end', () => {
        seenBody = raw
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({message: 'ok'}))
      })
    })

    const result = await client.post<{message: string}>('loopress/v1/plugins/activate', {slug: 'akismet'})

    expect(result).toEqual({message: 'ok'})
    expect(seenMethod).toBe('POST')
    expect(JSON.parse(seenBody)).toEqual({slug: 'akismet'})
  })

  it('PUTs a JSON body', async () => {
    let seen = ''
    const {client} = await serve((req, res) => {
      let raw = ''
      req.on('data', (chunk: Uint8Array) => {
        raw += Buffer.from(chunk).toString()
      })
      req.on('end', () => {
        seen = `${req.method} ${req.url} ${raw}`
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end('{"ok":true}')
      })
    })

    await expect(client.put('loopress/v1/options/blogname', {value: 'x'})).resolves.toEqual({ok: true})
    expect(seen).toBe('PUT /wp-json/loopress/v1/options/blogname {"value":"x"}')
  })

  it('DELETEs a path', async () => {
    let seenMethod = ''
    let seenUrl = ''
    const {client} = await serve((req, res) => {
      seenMethod = req.method ?? ''
      seenUrl = req.url ?? ''
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({deleted: true}))
    })

    const result = await client.delete<{deleted: boolean}>('wp/v2/users/5?reassign=1&force=true')

    expect(result).toEqual({deleted: true})
    expect(seenMethod).toBe('DELETE')
    expect(seenUrl).toBe('/wp-json/wp/v2/users/5?reassign=1&force=true')
  })

  it('tolerates an empty response body', async () => {
    const {client} = await serve((_req, res) => {
      res.writeHead(200)
      res.end()
    })

    await expect(client.post('loopress/v1/composer/sync', {})).resolves.toBeUndefined()
  })

  it('refuses a 200 whose body is a WordPress error, instead of taking it as the answer', async () => {
    const {client} = await serve((_req, res) => {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({code: 'qa_fault', data: {status: 500}, message: 'Injected error body'}))
    })

    await expect(client.put('loopress/v1/options/blogname', {value: 'x'})).rejects.toThrow(
      /answered 200 with an error: Injected error body \(qa_fault, 500\)/u,
    )
  })

  it('reads a 403 in a 200 body as a permission refusal', async () => {
    const {client} = await serve((_req, res) => {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({code: 'rest_forbidden', data: {status: 403}, message: 'No'}))
    })

    await expect(client.get('wp/v2/users')).rejects.toSatisfy(isForbiddenError)
  })

  it('keeps a 200 body that only looks like an error (no 4xx or 5xx status)', async () => {
    const body = {code: 'abc', data: {status: 200}, message: 'a value'}
    const {client} = await serve((_req, res) => {
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end(JSON.stringify(body))
    })

    await expect(client.get('loopress/v1/options/blogname')).resolves.toEqual(body)
  })

  it('applies a per-request timeout when one is passed', async () => {
    const {client} = await serve(() => {
      // accept the request, never respond
    })

    await expect(client.post('loopress/v1/composer/sync', {}, {timeoutMs: 100})).rejects.toThrow(
      /timed out after 0\.1s/u,
    )
  })

  it.each([500, 200])('never repeats its own credentials when the site echoes them in an error (%i)', async (status) => {
    const {siteUrl} = await serve((req, res) => {
      const header = req.headers.authorization ?? ''
      const echo = `${header} ${Buffer.from(header.slice(6), 'base64').toString()} pw=abcd1234abcd1234abcd1234`
      res.writeHead(status, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({code: 'debug', data: {status: 500}, message: `debug: ${echo}`}))
    })
    const client = new WpClient(siteUrl, 'admin:abcd1234abcd1234abcd1234', {name: 'local', type: 'local'})

    const error = (await client.get('loopress/v1/options').catch((error_: unknown) => error_)) as Error

    expect(error.message).toContain('debug: Basic [REDACTED] [REDACTED] pw=[REDACTED]')
    expect(error.message).not.toContain('abcd1234')
    expect(error.message).not.toContain(Buffer.from('admin:abcd1234abcd1234abcd1234').toString('base64'))
  })

  it('redacts its credentials from the reason of a 422 too', async () => {
    const {siteUrl} = await serve((_req, res) => {
      res.writeHead(422, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({error: 'bad reference, pw=abcd1234abcd1234abcd1234'}))
    })
    const client = new WpClient(siteUrl, 'admin:abcd1234abcd1234abcd1234', {name: 'local', type: 'local'})

    const error = await client.get('loopress/v1/options/blogname').catch((error_: unknown) => error_)

    expect(unprocessableReason(error)).toBe('bad reference, pw=[REDACTED]')
  })

  it.each([
    ['a JSON-escaped password', 'abcd1234abcd1234abcd1234', String.raw`{"error":"pw=\u0061bcd1234abcd1234abcd1234"}`],
    ['a slash escaped by PHP', 'abcd/1234/abcd', String.raw`{"error":"pw=abcd\/1234\/abcd"}`],
    ['a short account password', 'Tr0ub4d0', '{"error":"pw=Tr0ub4d0"}'],
  ])('redacts %s from the reason of a 422', async (_case, password, body) => {
    const {siteUrl} = await serve((_req, res) => {
      res.writeHead(422, {'Content-Type': 'application/json'})
      res.end(body)
    })
    const client = new WpClient(siteUrl, `admin:${password}`, {name: 'local', type: 'local'})

    const error = await client.get('loopress/v1/options/blogname').catch((error_: unknown) => error_)

    expect(unprocessableReason(error)).toBe('pw=[REDACTED]')
  })

  it('never quotes an answer that is not JSON, in the message or in a cause', async () => {
    const {siteUrl} = await serve((_req, res) => {
      res.writeHead(200)
      res.end('abcd1234abcd1234abcd1234')
    })
    const client = new WpClient(siteUrl, 'admin:abcd1234abcd1234abcd1234', {name: 'local', type: 'local'})

    const error = (await client.get('loopress/v1/options').catch((error_: unknown) => error_)) as Error

    expect(error.message).toBe(`Request to ${siteUrl}/wp-json/loopress/v1/options failed: the site's answer is not valid JSON.`)
    expect(error.cause).toBeUndefined()
  })

  it('maps a 401 to a friendly credentials error', async () => {
    const {client} = await serve((_req, res) => {
      res.writeHead(401)
      res.end('{}')
    })

    await expect(client.get('loopress/v1/plugins')).rejects.toThrow(/Authentication failed \(401\).*lps project config/u)
  })

  it('maps a 404 with no error body to a friendly missing-plugin error', async () => {
    const {client} = await serve((_req, res) => {
      res.writeHead(404)
      res.end('{}')
    })

    await expect(client.get('loopress/v1/plugins')).rejects.toThrow(/Endpoint not found \(404\)/u)
  })

  it("surfaces the server's own error message on a 404 instead of the generic missing-plugin one", async () => {
    const {client} = await serve((_req, res) => {
      res.writeHead(404, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({error: 'composer.lock not found'}))
    })

    await expect(client.get('loopress/v1/composer/lock')).rejects.toThrow(/composer\.lock not found/u)
  })

  describe('getAll', () => {
    const fullPage = Array.from({length: 100}, (_, i) => ({id: i}))
    const pageOf = (req: IncomingMessage): number => Number(new URL(req.url ?? '', 'https://x').searchParams.get('page'))

    it('walks every page and concatenates the results, stopping on the first short page', async () => {
      const seenUrls: string[] = []
      const {client} = await serve((req, res) => {
        seenUrls.push(req.url ?? '')
        const body = pageOf(req) === 1 ? fullPage : [{id: 100}, {id: 101}]
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify(body))
      })

      const all = await client.getAll<{id: number}>('wp/v2/pages?context=edit')

      expect(all).toHaveLength(102)
      expect(seenUrls).toEqual([
        '/wp-json/wp/v2/pages?context=edit&per_page=100&page=1',
        '/wp-json/wp/v2/pages?context=edit&per_page=100&page=2',
      ])
    })

    it("stops on WordPress core's 400 rest_post_invalid_page_number past the last page", async () => {
      const {client} = await serve((req, res) => {
        if (pageOf(req) > 1) {
          res.writeHead(400, {'Content-Type': 'application/json'})
          res.end(JSON.stringify({code: 'rest_post_invalid_page_number', data: {status: 400}}))
          return
        }

        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify(fullPage))
      })

      const all = await client.getAll<{id: number}>('wp/v2/pages')

      expect(all).toHaveLength(100)
    })

    it('rethrows a non-pagination error', async () => {
      const {client} = await serve((_req, res) => {
        res.writeHead(500)
        res.end('{}')
      })

      await expect(client.getAll('wp/v2/pages')).rejects.toThrow(/Request failed \(500\)/u)
    })

    it('starts the query string with "?" for a path without one, honouring a custom page size', async () => {
      const seenUrls: string[] = []
      const {client} = await serve((req, res) => {
        seenUrls.push(req.url ?? '')
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify(pageOf(req) === 1 ? [{id: 1}, {id: 2}] : [{id: 3}]))
      })

      const all = await client.getAll<{id: number}>('wp/v2/pages', {perPage: 2})

      expect(all).toEqual([{id: 1}, {id: 2}, {id: 3}])
      expect(seenUrls).toEqual(['/wp-json/wp/v2/pages?per_page=2&page=1', '/wp-json/wp/v2/pages?per_page=2&page=2'])
    })

    it('stops on an empty page even when the previous one was full', async () => {
      const {client} = await serve((req, res) => {
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify(pageOf(req) === 1 ? [{id: 1}] : []))
      })

      await expect(client.getAll('wp/v2/pages', {perPage: 1})).resolves.toEqual([{id: 1}])
    })

    it('stops on a page that is not an array instead of looping forever', async () => {
      let calls = 0
      const {client} = await serve((_req, res) => {
        calls += 1
        res.writeHead(200, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({not: 'a list'}))
      })

      await expect(client.getAll('wp/v2/pages')).resolves.toEqual([])
      expect(calls).toBe(1)
    })

    it('rethrows a 400 whose body is not JSON, or carries another code', async () => {
      const {client} = await serve((req, res) => {
        res.writeHead(400, {'Content-Type': 'text/html'})
        res.end(pageOf(req) === 1 ? '<html>bad</html>' : '')
      })

      await expect(client.getAll('wp/v2/pages')).rejects.toThrow(/Request failed \(400\)/u)
    })

    it('rethrows a 400 with an empty body', async () => {
      const {client} = await serve((_req, res) => {
        res.writeHead(400)
        res.end()
      })

      await expect(client.getAll('wp/v2/pages')).rejects.toThrow(/Request failed \(400\)/u)
    })

    it('rethrows a 400 whose JSON code is not the pagination one', async () => {
      const {client} = await serve((_req, res) => {
        res.writeHead(400, {'Content-Type': 'application/json'})
        res.end(JSON.stringify({code: 'rest_invalid_param'}))
      })

      await expect(client.getAll('wp/v2/pages')).rejects.toThrow(/Request failed \(400\)/u)
    })
  })

  it('maps other HTTP errors to a generic message with the status code', async () => {
    const {client, siteUrl} = await serve((_req, res) => {
      res.writeHead(500)
      res.end('{}')
    })

    // Exact match on the whole message: proves the URL formatWpError() is given is really the
    // full `${siteUrl}/wp-json/${path}` it was called with, not an empty/placeholder string.
    await expect(client.get('loopress/v1/plugins')).rejects.toThrow(
      `Request failed (500) on ${siteUrl}/wp-json/loopress/v1/plugins.`,
    )
  })

  it("surfaces the server's own error message alongside the status code", async () => {
    const {client} = await serve((_req, res) => {
      res.writeHead(500, {'Content-Type': 'application/json'})
      res.end(JSON.stringify({error: 'Multiple snippet plugins are active at once.'}))
    })

    await expect(client.get('loopress/v1/snippets')).rejects.toThrow(
      /Request failed \(500\).*Multiple snippet plugins are active at once\./u,
    )
  })
})


describe('formatWpError', () => {
  const url = 'https://example.com/wp-json/loopress/v1/plugins'

  it('names the cause of a refused connection, whose message Node leaves empty', () => {
    expect(formatWpError({code: 'ECONNREFUSED', message: '', name: 'RequestError'}, url)).toBe(
      `Could not reach https://example.com: connection refused, the site may be down. Run \`lps doctor\` to check the environment.`,
    )
  })

  it('falls back to the error code when an unknown network error has no message', () => {
    expect(formatWpError({code: 'EPROTO', message: ''}, url)).toBe(`Request to ${url} failed: EPROTO`)
  })

  it('suggests lps project config on 401 and on a WordPress 403', () => {
    const wordpressError = JSON.stringify({code: 'rest_forbidden', message: 'Nope.'})
    for (const response of [{statusCode: 401}, {body: wordpressError, statusCode: 403}]) {
      const message = formatWpError({response}, url)
      expect(message).toContain(`Authentication failed (${response.statusCode})`)
      expect(message).toContain('lps project config')
    }
  })

  it('blames a firewall, not the credentials, on a 403 that is not a WordPress JSON error', () => {
    for (const body of [undefined, '', '<html><body>403 Forbidden, ModSecurity</body></html>', '{"foo":1}']) {
      const message = formatWpError({response: {body, statusCode: 403}}, url)
      expect(message).toContain(`Request blocked (403) on ${url}`)
      expect(message).toContain('ModSecurity, Imunify360, Wordfence')
      expect(message).not.toContain('lps project config')
    }
  })

  it('names the HTTP authentication in front of WordPress on a 401 that is a web page', () => {
    const body = '<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN"><title>401 Unauthorized</title>'
    const message = formatWpError({response: {body, statusCode: 401}}, url)
    expect(message).toContain(`Request blocked (401) on ${url}`)
    expect(message).toContain('HTTP authentication')
    expect(message).not.toContain('lps project config')
  })

  it('blames the permalinks, not a missing plugin, when /wp-json/ is not the REST API', () => {
    const notJson = new SyntaxError(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`)
    for (const error of [{response: {body: '<!DOCTYPE HTML><title>404 Not Found</title>', statusCode: 404}}, notJson]) {
      const message = formatWpError(error, url)
      expect(message).toContain('the WordPress REST API is not served there')
      expect(message).toContain('Settings > Permalinks')
      expect(message).not.toContain('Is the required plugin installed')
      expect(message).not.toContain('Unexpected token')
    }
  })

  it("shows a Loopress controller's own refusal on a 403 instead of blaming the credentials", () => {
    const body = JSON.stringify({error: '&quot;secure_auth_key&quot; looks like a stored secret and is not readable.'})
    const message = formatWpError({response: {body, statusCode: 403}}, url)
    expect(message).toBe(`Request refused (403) on ${url}: "secure_auth_key" looks like a stored secret and is not readable.`)
  })

  it('shows a Loopress permission check refusal (multisite) instead of blaming the credentials', () => {
    const body = JSON.stringify({code: 'loopress_multisite_super_admin_required', data: {status: 403}, message: 'On a multisite network, only a super admin can change code.'})
    const message = formatWpError({response: {body, statusCode: 403}}, url)
    expect(message).toBe(`Request refused (403) on ${url}: On a multisite network, only a super admin can change code.`)
  })

  it("keeps the credentials hint for WordPress core's own 401/403 bodies", () => {
    const body = JSON.stringify({code: 'rest_forbidden', message: 'Sorry, you are not allowed to do that.'})
    expect(formatWpError({response: {body, statusCode: 403}}, url)).toContain('lps project config')
  })

  it('decodes the HTML entities esc_html() puts in server messages, ampersand last', () => {
    const body = JSON.stringify({error: 'Tom &amp; Jerry&#039;s &lt;b&gt; &amp;quot;'})
    expect(formatWpError({response: {body, statusCode: 500}}, url)).toBe(`Request failed (500) on ${url}: Tom & Jerry's <b> &quot;`)
  })

  it('mentions the plugin on a 404 with no error body', () => {
    expect(formatWpError({response: {body: '{}', statusCode: 404}}, url)).toContain('Is the required plugin installed')
  })

  // Regression coverage: a Loopress controller can legitimately return 404 with its own
  // {error} body for an applicative "not found" (e.g. composer/lock on a site that never
  // had dependencies pushed). That message must win over the generic missing-plugin one.
  it("prefers the server's own {error} message over the generic missing-plugin one on a 404", () => {
    const body = JSON.stringify({error: 'composer.lock not found'})
    const message = formatWpError({response: {body, statusCode: 404}}, url)
    expect(message).toContain('composer.lock not found')
    expect(message).not.toContain('Is the required plugin installed')
  })

  it("includes the server's own {error} message for other status codes", () => {
    const body = JSON.stringify({error: 'Multiple snippet plugins are active at once.'})
    const message = formatWpError({response: {body, statusCode: 500}}, url)
    // Exact match: with no {output} field, the message must be exactly the summary alone, not
    // "summary\nundefined" (which a broken `summary || detail` check would also produce, since
    // both toContain() checks below would still pass against that longer, buggy string).
    expect(message).toBe(`Request failed (500) on ${url}: Multiple snippet plugins are active at once.`)
  })

  // Regression coverage: ComposerController::sync() (and others) pair a short, generic
  // {error} ("Sync failed.") with the real Composer trace in a separate {output} field.
  // Reading only {error} hid the one piece of text that actually explains the failure.
  it("includes the server's {output} field alongside a generic {error} summary", () => {
    const body = JSON.stringify({
      error: 'Sync failed.',
      output: 'In PluginManager.php line 821:\n  composer/installers contains a Composer plugin which is blocked...',
    })
    const message = formatWpError({response: {body, statusCode: 500}}, url)
    expect(message).toContain('Sync failed.')
    expect(message).toContain('PluginManager.php line 821')
  })

  it('falls back to the {output} field alone when there is no {error} field', () => {
    const body = JSON.stringify({output: 'Some raw tool output with no summary.'})
    const message = formatWpError({response: {body, statusCode: 500}}, url)
    expect(message).toContain('Some raw tool output with no summary.')
  })

  it('trims leading/trailing whitespace from the {output} field before including it', () => {
    const body = JSON.stringify({error: 'Sync failed.', output: '  actual detail  '})
    const message = formatWpError({response: {body, statusCode: 500}}, url)
    // Exact match: an untrimmed {output} would leave the padding spaces around "actual detail".
    expect(message).toBe(`Request failed (500) on ${url}: Sync failed.\nactual detail`)
  })

  it("includes the server's own {message} field when there is no {error} field", () => {
    const body = JSON.stringify({message: 'Something else went wrong.'})
    const message = formatWpError({response: {body, statusCode: 500}}, url)
    expect(message).toContain('Something else went wrong.')
  })

  // Regression coverage: WP core's own generic body for a route it never registered (e.g.
  // pushing to an endpoint a stale, pre-update plugin version doesn't expose yet) has a
  // {message} field too, so it used to win over the "is the plugin up to date?" fallback and
  // read like the endpoint doesn't exist at all instead of pointing at a version mismatch.
  it("prefers the generic missing-plugin message over WP core's own rest_no_route body on a 404", () => {
    const body = JSON.stringify({code: 'rest_no_route', data: {status: 404}, message: 'No route was found matching the URL and request method.'})
    const message = formatWpError({response: {body, statusCode: 404}}, url)
    expect(message).toContain('Is the required plugin installed')
    expect(message).not.toContain('No route was found')
  })

  it('falls back to the generic message when the body has neither field', () => {
    const message = formatWpError({response: {body: '{}', statusCode: 500}}, url)
    expect(message).toBe(`Request failed (500) on ${url}.`)
  })

  it('falls back to the generic message when the body is not valid JSON', () => {
    const message = formatWpError({response: {body: 'not json', statusCode: 500}}, url)
    expect(message).toBe(`Request failed (500) on ${url}.`)
  })

  it('mentions the timeout duration on TimeoutError', () => {
    expect(formatWpError({name: 'TimeoutError'}, url)).toContain('timed out after 30s')
  })

  it('falls back to the original message for network errors', () => {
    expect(formatWpError(new Error('ECONNREFUSED'), url)).toContain('ECONNREFUSED')
  })

  // Regression coverage: `err.message ?? String(error)` only distinguishes itself from
  // `err.message && String(error)` when message is actually absent, an Error's message is
  // always truthy in the test above so both operators produce a message containing the same
  // text. A thrown value with no `.message` at all is the case that tells them apart.
  it('falls back to String(error) when the thrown value has no message property at all', () => {
    expect(formatWpError('a plain string error', url)).toBe('Request to https://example.com/wp-json/loopress/v1/plugins failed: a plain string error')
  })

  it('treats a whitespace-only {error} field the same as an absent one', () => {
    const message = formatWpError({response: {body: JSON.stringify({error: ' '.repeat(3)}), statusCode: 500}}, url)
    expect(message).toBe(`Request failed (500) on ${url}.`)
  })

  it('treats a whitespace-only {output} field the same as an absent one', () => {
    const message = formatWpError({response: {body: JSON.stringify({output: ' '.repeat(3)}), statusCode: 500}}, url)
    expect(message).toBe(`Request failed (500) on ${url}.`)
  })

  it('falls back to the generic message when the response has no body at all (not even an empty one)', () => {
    const message = formatWpError({response: {statusCode: 500}}, url)
    expect(message).toBe(`Request failed (500) on ${url}.`)
  })
})

describe('isNotFoundError', () => {
  it('is true for a cause with a 404 statusCode', () => {
    expect(isNotFoundError(new Error('x', {cause: {response: {statusCode: 404}}}))).toBe(true)
  })

  it('is false for a cause with a different statusCode', () => {
    expect(isNotFoundError(new Error('x', {cause: {response: {statusCode: 500}}}))).toBe(false)
  })

  it('is false, not a throw, when the error has no cause at all', () => {
    expect(isNotFoundError(new Error('x'))).toBe(false)
  })

  it('is false, not a throw, when the cause has no response', () => {
    expect(isNotFoundError(new Error('x', {cause: {}}))).toBe(false)
  })

  it('is false, not a throw, when the thrown value itself is null or undefined', () => {
    expect(isNotFoundError(null)).toBe(false)
    expect(isNotFoundError(undefined)).toBe(false)
  })
})

describe('isApplicative404', () => {
  const marker = 'composer.lock not found'

  it('is true for a 404 whose JSON body error matches the marker', () => {
    const error = new Error('x', {cause: {response: {body: JSON.stringify({error: marker}), statusCode: 404}}})
    expect(isApplicative404(error, marker)).toBe(true)
  })

  it('is false for a 404 whose body error is a different marker', () => {
    const error = new Error('x', {cause: {response: {body: JSON.stringify({error: 'something else'}), statusCode: 404}}})
    expect(isApplicative404(error, marker)).toBe(false)
  })

  it('is false for a 404 with no body', () => {
    expect(isApplicative404(new Error('x', {cause: {response: {statusCode: 404}}}), marker)).toBe(false)
  })

  it('is false for a 404 with a non-JSON body', () => {
    const error = new Error('x', {cause: {response: {body: '<html>404</html>', statusCode: 404}}})
    expect(isApplicative404(error, marker)).toBe(false)
  })

  it('is false for a non-404 even if the body matches', () => {
    const error = new Error('x', {cause: {response: {body: JSON.stringify({error: marker}), statusCode: 500}}})
    expect(isApplicative404(error, marker)).toBe(false)
  })
})

describe('isTimeoutError', () => {
  it('is true for a cause named TimeoutError', () => {
    expect(isTimeoutError(new Error('x', {cause: {name: 'TimeoutError'}}))).toBe(true)
  })

  it('is false for a cause with a different name', () => {
    expect(isTimeoutError(new Error('x', {cause: {name: 'HTTPError'}}))).toBe(false)
  })

  it('is false, not a throw, when the error has no cause at all', () => {
    expect(isTimeoutError(new Error('x'))).toBe(false)
  })

  it('is false, not a throw, when the cause has no name', () => {
    expect(isTimeoutError(new Error('x', {cause: {}}))).toBe(false)
  })

  it('is false, not a throw, when the thrown value itself is null or undefined', () => {
    expect(isTimeoutError(null)).toBe(false)
    expect(isTimeoutError(undefined)).toBe(false)
  })

  describe('error helpers on malformed errors', () => {
    const withResponse = (response: Record<string, unknown>) => ({cause: {response}})

    it('refuses a URL that does not parse, and names an unknown environment', () => {
      expect(() => {
        assertSecureSiteUrl('not a url', {name: 'production', type: 'production'})
      }).toThrow(/^Invalid site URL: not a url$/u)
      // Built from parts: a lint autofix rewrites a plain-HTTP literal to HTTPS.
      const plainHttp = ['http', '//example.com'].join(':')
      expect(() => {
        assertSecureSiteUrl(plainHttp, undefined)
      }).toThrow(
        'Refusing to send credentials over plain HTTP for the "unknown" environment: the Application Password would travel in cleartext. Use HTTPS. Plain HTTP is allowed only for an environment of type "local".',
      )
    })

    it.each([null, undefined, {}, {cause: {}}])('reads %j as neither a 404 nor a 403', (error) => {
      expect(isNotFoundError(error)).toBe(false)
      expect(isForbiddenError(error)).toBe(false)
    })

    it('reads only a non-WordPress 403 as a firewall block', () => {
      expect(isFirewallBlock(withResponse({body: '<html>blocked</html>', statusCode: 403}))).toBe(true)
      expect(isFirewallBlock(withResponse({statusCode: 403}))).toBe(true)
      expect(isFirewallBlock(withResponse({body: '{"code":"rest_forbidden","message":"x"}', statusCode: 403}))).toBe(false)
      expect(isFirewallBlock(withResponse({body: '{"error":"x"}', statusCode: 403}))).toBe(false)
      expect(isFirewallBlock(withResponse({statusCode: 401}))).toBe(false)
    })

    it('reads a 403 as forbidden', () => {
      expect(isForbiddenError(withResponse({statusCode: 403}))).toBe(true)
      expect(isForbiddenError(withResponse({statusCode: 401}))).toBe(false)
    })

    it.each([
      [null],
      [withResponse({body: '{"code":"x"}', statusCode: 400})],
      [withResponse({statusCode: 409})],
      [withResponse({body: 'oops', statusCode: 409})],
      [withResponse({body: '{"code":"y"}', statusCode: 409})],
    ])('does not read %j as conflict x', (error) => {
      expect(isConflictCode(error, 'x')).toBe(false)
    })

    it('reads a 409 tagged with the code', () => {
      expect(isConflictCode(withResponse({body: '{"code":"x"}', statusCode: 409}), 'x')).toBe(true)
    })

    it.each([[{}], [{cause: {}}], [withResponse({})], [withResponse({body: ''})], [withResponse({body: 'oops'})], [withResponse({body: '{"code":"x"}'})]])(
      'does not read %j as past the last page',
      (error) => {
        expect(isInvalidPageNumber(error)).toBe(false)
      },
    )

    it('reads a 404 without a body as no applicative 404', () => {
      expect(isApplicative404(withResponse({statusCode: 404}), 'Not found')).toBe(false)
    })
  })

  describe('formatWpError server messages', () => {
    const url = 'https://acme.com/wp-json/loopress/v1/x'
    const failure = (statusCode: number, body?: string) => ({response: {body, statusCode}})

    it.each([
      [failure(403), 'Request blocked (403)'],
      [failure(403, 'oops'), 'Request blocked (403)'],
      [failure(403, '{"error":"  "}'), 'Authentication failed (403)'],
      [failure(403, '{"error":5}'), 'Request blocked (403)'],
      [failure(403, '{"code":"rest_forbidden"}'), 'Authentication failed (403)'],
      [failure(403, '{"error":"Option &quot;x&quot; is protected"}'), `Request refused (403) on ${url}: Option "x" is protected`],
    ])('formats %j', (error, expected) => {
      expect(formatWpError(error, url)).toContain(expected)
    })

    it.each([
      [failure(500), `Request failed (500) on ${url}.`],
      [failure(500, 'oops'), `Request failed (500) on ${url}.`],
      [failure(500, '{"error":"  "}'), `Request failed (500) on ${url}.`],
      [failure(500, '{"message":5}'), `Request failed (500) on ${url}.`],
      [failure(500, '{"output":"  composer trace  "}'), `Request failed (500) on ${url}: composer trace`],
      [failure(500, '{"error":"Sync failed.","output":"  "}'), `Request failed (500) on ${url}: Sync failed.`],
    ])('formats %j exactly', (error, expected) => {
      expect(formatWpError(error, url)).toBe(expected)
    })
  })
})

describe('plain HTTP follows the environment type, not its name', () => {
  // Built from parts: a lint autofix rewrites a plain-HTTP literal to HTTPS.
  const plainHttp = ['http', '//127.0.0.1'].join(':')

  it('allows it for a local-typed environment with any name', () => {
    expect(() => { assertSecureSiteUrl(plainHttp, {name: 'dev-box', type: 'local'}) }).not.toThrow()
  })

  it('refuses it for an environment named local but of another type', () => {
    expect(() => { assertSecureSiteUrl(plainHttp, {name: 'local', type: 'production'}) }).toThrow(/cleartext/iu)
  })
})

describe('isLocalHost', () => {
  it.each([
    'localhost', 'shop.localhost', '127.0.0.1', '127.8.0.2', '::1', '[::1]', '10.0.0.5', '172.16.3.4', '172.31.255.1', '192.168.1.20',
    'wordpress', 'site.test', 'site.local', 'db.internal', 'nas.lan', 'site.home.arpa', 'mysite.ddev.site', 'mysite.lndo.site', 'LOCALHOST',
  ])('accepts %s', (host) => {
    expect(isLocalHost(host)).toBe(true)
  })

  it.each(['example.com', 'www.acme.co.uk', '8.8.8.8', '172.32.0.1', '192.169.0.1', '2001:db8::1', 'localhost.example.com', ''])(
    'refuses %s',
    (host) => {
      expect(isLocalHost(host)).toBe(false)
    },
  )

  it('refuses plain HTTP to a public host even for type local, before any request', () => {
    const url = ['http', '//example.com'].join(':')
    expect(() => { assertSecureSiteUrl(url, {name: 'local', type: 'local'}) }).toThrow(/local host/iu)
  })
})

describe('WpClient and a path that is a full URL', () => {
  it('never sends the credentials to another host', async () => {
    const received: string[] = []
    const other = createServer((request, response) => {
      received.push(request.headers.authorization ?? '')
      response.end('{}')
    })
    await new Promise<void>((resolve) => { other.listen(0, '127.0.0.1', resolve) })
    const client = new WpClient('http://127.0.0.1:1', 'user:pw', {name: 'local', type: 'local'})
    const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}/x`

    try {
      await expect(client.probe(url)).rejects.toThrow()
      await expect(client.get(url)).rejects.toThrow()
      expect(received).toEqual([])
    } finally {
      await new Promise((resolve) => { other.close(resolve) })
    }
  })
})
