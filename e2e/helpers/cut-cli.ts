import type {AddressInfo} from 'node:net'

import {spawn} from 'node:child_process'
import {readFileSync, writeFileSync} from 'node:fs'
import {createServer, request as httpRequest} from 'node:http'
import {request as httpsRequest} from 'node:https'
import {join} from 'node:path'

import {CLI_ENTRY, type WpCredentials} from './environment.js'

// Runs the CLI and kills it (SIGKILL) right after the site applied its Nth write to a path matching
// `path`: the site answered, the CLI never sees it. A proxy in front of the site counts the writes.
// Resolves once the CLI is dead, throws when it ended by itself before that write.
export async function cutCli(
  args: string[],
  cut: {afterWrite: number; homeDir: string; path: RegExp; projectDir: string; wp: WpCredentials},
): Promise<void> {
  const site = new URL(cut.wp.url)
  let writes = 0
  let killed = false

  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      const isWrite = incoming.method !== 'GET' && cut.path.test(incoming.url ?? '')
      const forwarded = (site.protocol === 'https:' ? httpsRequest : httpRequest)(
        {headers: {...incoming.headers, host: site.host}, hostname: site.hostname, method: incoming.method, path: incoming.url, port: site.port || undefined},
        (answer) => {
          const body: Buffer[] = []
          answer.on('data', (chunk: Buffer) => body.push(chunk))
          answer.on('end', () => {
            // A write the site refused was not applied.
            if (isWrite && (answer.statusCode ?? 500) < 400 && ++writes === cut.afterWrite) {
              killed = true
              child.kill('SIGKILL')
              return
            }

            outgoing.writeHead(answer.statusCode ?? 502, answer.headers)
            outgoing.end(Buffer.concat(body))
          })
        },
      )
      forwarded.on('error', () => outgoing.destroy())
      forwarded.end(Buffer.concat(chunks))
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })

  // Same environment name, so the snapshots and the last-seen record are the ones the other runs use.
  const configFile = join(cut.homeDir, '.config', 'loopress', 'config.json')
  const config = readFileSync(configFile, 'utf8')
  writeFileSync(configFile, config.replaceAll(JSON.stringify(cut.wp.url), JSON.stringify(`http://127.0.0.1:${(server.address() as AddressInfo).port}${site.pathname.replace(/\/$/, '')}`)))

  let printed = ''
  const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
    cwd: cut.projectDir,
    env: {...process.env, HOME: cut.homeDir, XDG_CONFIG_HOME: undefined, XDG_DATA_HOME: undefined},
  })
  child.stdout.on('data', (chunk: Buffer) => (printed += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (printed += chunk.toString()))
  await new Promise<void>((resolve) => {
    child.on('close', () => resolve())
  })

  writeFileSync(configFile, config)
  server.closeAllConnections()
  server.close()
  if (!killed) throw new Error(`lps ${args.join(' ')} ended before write ${cut.afterWrite}.\n${printed}`)
}
