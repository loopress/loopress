import {type ChildProcessWithoutNullStreams, spawn} from 'node:child_process'
import {appendFileSync} from 'node:fs'

// SSH transport of WpClient (experimental, see the SSH Transport POC report): the same REST
// paths and bodies, replayed on the server by the plugin's `wp loopress serve|request`
// (wordpress-plugin/src/Transport), with the capabilities of a WordPress user instead of an
// Application Password. Answers keep the HTTP shape (status + JSON body), so WpClient turns them
// into the same errors as got's and every isNotFoundError/formatWpError caller works unchanged.

export type SshEnvironment = {
  host: string
  mode?: 'php' | 'request' | 'serve'
  path?: string
  user: string
  wp?: string
}

export type SshAnswer = {body: string; statusCode: number; total?: null | string}

type HttpMethod = 'delete' | 'get' | 'post' | 'put'

export const MARKER = '\u{1E}'

// Single quotes for a POSIX shell: the remote command goes through the login shell of the SSH user.
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`
}

// BatchMode: never a password prompt, an agent or CI must fail rather than hang. Extra options
// (an -F config, a ProxyCommand) from LPS_SSH_OPTIONS, space separated, for the POC benchmarks.
export function sshArgs(env: SshEnvironment, remote: string): string[] {
  const extra = (process.env.LPS_SSH_OPTIONS ?? '').split(' ').filter(Boolean)
  return [...extra, '-T', '-o', 'BatchMode=yes', env.host, remote]
}

// Boots WordPress without WP-CLI (mode "php"): hosts with SSH and PHP but no `wp` binary.
const PHP_BOOTSTRAP = [
  "$_SERVER['HTTP_HOST'] = $_SERVER['HTTP_HOST'] ?? 'localhost';",
  "$_SERVER['REQUEST_URI'] = '/';",
  "define('WP_USE_THEMES', false);",
  "require rtrim($argv[1], '/') . '/wp-load.php';",
  '$u = get_user_by("login", $argv[2]);',
  String.raw`if (!$u) { fwrite(STDERR, "Unknown WordPress user\n"); exit(1); }`,
  'wp_set_current_user($u->ID);',
  // WP-CLI runs with no memory limit; plain php keeps php.ini's. wp-admin's own raise (256M by default).
  "wp_raise_memory_limit('admin');",
  String.raw`if (!class_exists("Loopress\\Transport\\Service\\LineServer")) { fwrite(STDERR, "Loopress plugin missing or too old\n"); exit(1); }`,
  String.raw`(new Loopress\Transport\Service\LineServer(new Loopress\Transport\Service\RequestReplayer()))->run(STDIN, STDOUT);`,
].join(' ')

export function remoteCommand(env: SshEnvironment, request?: {method: HttpMethod; path: string; withBody: boolean}): string {
  if (env.mode === 'php') {
    return ['php', '-r', shellQuote(PHP_BOOTSTRAP), '--', shellQuote(env.path ?? '.'), shellQuote(env.user)].join(' ')
  }

  const wp = [env.wp ?? 'wp', ...(env.path ? [`--path=${shellQuote(env.path)}`] : []), `--user=${shellQuote(env.user)}`]
  if (!request) return [...wp, 'loopress', 'serve'].join(' ')
  return [...wp, 'loopress', 'request', request.method.toUpperCase(), shellQuote(request.path), ...(request.withBody ? ['--body'] : [])].join(' ')
}

// The JSON answer lines of the server, skipping anything else printed on stdout.
export function parseAnswerLines(chunk: string): Array<Record<string, unknown>> {
  return chunk
    .split('\n')
    .filter((line) => line.startsWith(MARKER))
    .map((line) => JSON.parse(line.slice(MARKER.length)) as Record<string, unknown>)
}

export class SshTransportError extends Error {
  readonly code = 'ESSH'
  override readonly name = 'SshTransportError'
}

// Named like got's timeout error: isTimeoutError() and formatWpError() read the name.
export class SshTimeoutError extends Error {
  override readonly name = 'TimeoutError'
}

type Pending = {
  id: number
  line: string
  reject: (error: Error) => void
  resolve: (answer: SshAnswer) => void
  timer?: NodeJS.Timeout
}

// One `wp loopress serve` over one SSH connection, answering every request of the command. Requests
// are pipelined (written without waiting), the server runs them in order. When an answer says
// `recycle` (the write changed the code WordPress booted with), the server has exited without
// reading further: the requests still unanswered are sent again to a fresh session.
export class SshSession {
  private buffer = ''
  private child: ChildProcessWithoutNullStreams | undefined
  private readonly env: SshEnvironment
  private nextId = 1
  private pending: Pending[] = []
  private readonly spawnFn: typeof spawn

  private stderr = ''

  constructor(env: SshEnvironment, spawnFn: typeof spawn = spawn) {
    this.env = env
    this.spawnFn = spawnFn
  }

  close(): void {
    this.child?.stdin.end()
    this.child = undefined
  }

  async send(method: HttpMethod, path: string, json: unknown, timeoutMs: number): Promise<SshAnswer> {
    const id = this.nextId++
    const line = JSON.stringify({body: json ?? null, id, method: method.toUpperCase(), path}) + '\n'
    return new Promise<SshAnswer>((resolve, reject) => {
      const entry: Pending = {id, line, reject, resolve}
      entry.timer = setTimeout(() => {
        this.fail(new SshTimeoutError(`SSH request timed out after ${timeoutMs / 1000}s`))
      }, timeoutMs)
      this.pending.push(entry)
      // POC: the request lines of a command, to replay them as one batch (solution D of the report).
      if (process.env.LPS_SSH_TRACE) appendFileSync(process.env.LPS_SSH_TRACE, line)
      this.ensureChild().stdin.write(line)
      this.ref()
    })
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child
    const child = this.spawnFn('ssh', sshArgs(this.env, remoteCommand(this.env)), {stdio: 'pipe'})
    if (process.env.LPS_SSH_TRACE) appendFileSync(process.env.LPS_SSH_TRACE, '#spawn\n')
    this.child = child
    this.buffer = ''
    this.stderr = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { this.onData(child, chunk); })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderr += chunk
    })
    child.on('error', (error) => { this.fail(new SshTransportError(`Could not run ssh: ${error.message}`)); })
    child.on('close', (code) => {
      if (this.child !== child) return
      this.child = undefined
      if (this.pending.length > 0) {
        const reason = this.stderr.trim() || `exit code ${code}`
        this.fail(new SshTransportError(`SSH session to ${this.env.host} ended: ${reason}`))
      }
    })
    return child
  }

  private fail(error: Error): void {
    const {pending} = this
    this.pending = []
    for (const entry of pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }

    this.child?.kill()
    this.child = undefined
  }

  private onData(child: ChildProcessWithoutNullStreams, chunk: string): void {
    this.buffer += chunk
    const end = this.buffer.lastIndexOf('\n')
    if (end === -1) return
    const complete = this.buffer.slice(0, end)
    this.buffer = this.buffer.slice(end + 1)
    for (const answer of parseAnswerLines(complete)) {
      if (answer.ready) continue
      const index = this.pending.findIndex((entry) => entry.id === answer.id)
      if (index === -1) continue
      const [entry] = this.pending.splice(index, 1)
      if (!entry) continue
      clearTimeout(entry.timer)
      entry.resolve({
        body: typeof answer.body === 'string' ? answer.body : '',
        statusCode: typeof answer.status === 'number' ? answer.status : 500,
        total: typeof answer.total === 'string' ? answer.total : null,
      })
      if (answer.recycle === true) this.recycle(child)
    }

    if (this.pending.length === 0) this.unref()
  }

  // The server exits after a recycling answer: what it had not answered yet goes to a new one.
  private recycle(child: ChildProcessWithoutNullStreams): void {
    if (this.child === child) {
      this.child = undefined
      child.stdin.end()
    }

    if (this.pending.length === 0) return
    const next = this.ensureChild()
    for (const entry of this.pending) next.stdin.write(entry.line)
  }

  private ref(): void {
    this.child?.ref()
    ;(this.child?.stdout as unknown as {ref?: () => void})?.ref?.()
  }

  // Idle, the session must not keep the CLI alive: the process ends, stdin closes, the server exits.
  private unref(): void {
    this.child?.unref()
    ;(this.child?.stdout as unknown as {unref?: () => void})?.unref?.()
    ;(this.child?.stderr as unknown as {unref?: () => void})?.unref?.()
    ;(this.child?.stdin as unknown as {unref?: () => void})?.unref?.()
  }
}

// One session per server for the whole CLI process: `lps push` runs one sub-command per resource,
// each with its own WpClient, and each would otherwise boot WordPress again.
const sessions = new Map<string, SshSession>()
export function sharedSession(env: SshEnvironment): SshSession {
  const key = JSON.stringify([env.host, env.path, env.user, env.wp, env.mode])
  let session = sessions.get(key)
  if (!session) {
    session = new SshSession(env)
    sessions.set(key, session)
  }

  return session
}

// One SSH process, one WordPress boot per request (mode "request").
export async function sendOnce(
  env: SshEnvironment,
  method: HttpMethod,
  path: string,
  json: unknown,
  timeoutMs: number,
  spawnFn: typeof spawn = spawn,
): Promise<SshAnswer> {
  const withBody = json !== undefined
  const child = spawnFn('ssh', sshArgs(env, remoteCommand(env, {method, path, withBody})), {stdio: 'pipe'})
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })
  child.stdin.end(withBody ? JSON.stringify(json) : undefined)
  return new Promise<SshAnswer>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new SshTimeoutError(`SSH request timed out after ${timeoutMs / 1000}s`))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new SshTransportError(`Could not run ssh: ${error.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const [answer] = parseAnswerLines(stdout)
      if (!answer) {
        reject(new SshTransportError(`SSH command on ${env.host} failed: ${stderr.trim() || `exit code ${code}`}`))
        return
      }

      resolve({
        body: typeof answer.body === 'string' ? answer.body : '',
        statusCode: typeof answer.status === 'number' ? answer.status : 500,
        total: typeof answer.total === 'string' ? answer.total : null,
      })
    })
  })
}

// The shape of got's HTTPError that responseOf() and formatWpError() read.
export function httpErrorOf(answer: SshAnswer): Error {
  return Object.assign(new Error(`Response code ${answer.statusCode}`), {
    name: 'HTTPError',
    response: {body: answer.body, statusCode: answer.statusCode},
  })
}
