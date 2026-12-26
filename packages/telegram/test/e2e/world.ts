// End-to-end test world: real tmag and fakeagent built from this repository,
// private tmux server under a short /tmp socket directory, real tmag serve,
// and an in-process HTTP mock Telegram Bot API server. Nothing touches the
// developer's tmux server, agents, tmag state or real Telegram API.

import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { InlineKeyboardMarkup, TelegramUpdate } from '../../src/telegram.ts'

export const packageRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const repoRoot = resolve(packageRoot, '../..')

export function skip(): string | false {
  for (const tool of ['go', 'tmux']) {
    if (spawnSync('sh', ['-c', `command -v ${tool}`]).status !== 0) return `${tool} is not installed`
  }
  return false
}

let builtBin: string | undefined

function buildBinaries(): string {
  if (builtBin) return builtBin
  const bin = mkdtempSync(join(tmpdir(), 'tmag-tg-bin-'))
  process.once('exit', () => rmSync(bin, { recursive: true, force: true }))
  execFileSync('go', ['build', '-o', join(bin, 'tmag'), './cmd/tmag'], { cwd: repoRoot, stdio: 'inherit' })
  execFileSync('go', ['build', '-o', join(bin, 'fake'), './internal/e2e/fakeagent'], {
    cwd: repoRoot,
    stdio: 'inherit',
  })
  copyFileSync(join(bin, 'fake'), join(bin, 'claude'))
  chmodSync(join(bin, 'claude'), 0o755)
  builtBin = bin
  return bin
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const s = createNetServer().listen(0, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => (typeof a === 'object' && a ? resolvePort(a.port) : reject(new Error('no port'))))
    })
  })
}

export interface RecordedMessage {
  id: number
  chat_id: number
  text: string
  reply_markup?: InlineKeyboardMarkup
  reply_to?: number
}

export interface RecordedEdit {
  message_id: number
  chat_id: number
  text: string
  reply_markup?: InlineKeyboardMarkup
}

export class MockTelegramServer {
  readonly token: string
  readonly sent: RecordedMessage[] = []
  readonly edits: RecordedEdit[] = []
  readonly callbacks: { callback_query_id: string; text?: string }[] = []
  livePolls = 0

  #server: Server
  #port = 0
  #nextMsgId = 100
  #nextUpdateId = 1
  #queue: TelegramUpdate[] = []
  #waiters = new Set<() => void>()

  constructor(token: string) {
    this.token = token
    this.#server = createServer((req, res) => {
      void this.#handle(req, res)
    })
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.#port}`
  }

  async start(): Promise<void> {
    await new Promise<void>((resolveStart) => {
      this.#server.listen(0, '127.0.0.1', () => {
        const addr = this.#server.address()
        if (typeof addr === 'object' && addr) this.#port = addr.port
        resolveStart()
      })
    })
  }

  async close(): Promise<void> {
    for (const wake of this.#waiters) wake()
    this.#waiters.clear()
    await new Promise<void>((resolveClose) => this.#server.close(() => resolveClose()))
  }

  push(update: Omit<TelegramUpdate, 'update_id'>): number {
    const id = this.#nextUpdateId++
    this.#queue.push({ update_id: id, ...update })
    for (const wake of this.#waiters) wake()
    this.#waiters.clear()
    return id
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const prefix = `/bot${this.token}/`
    const url = req.url ?? ''
    if (!url.startsWith(prefix)) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }))
      return
    }
    const method = url.slice(prefix.length)
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {}

    const reply = (result: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, result }))
    }

    switch (method) {
      case 'getMe':
        reply({ id: 1, is_bot: true, username: 'tmag_e2e_bot' })
        return
      case 'getUpdates': {
        const offset = typeof body.offset === 'number' ? body.offset : undefined
        const timeout = typeof body.timeout === 'number' ? body.timeout : 0
        if (offset === -1 && timeout === 0) {
          const last = this.#queue[this.#queue.length - 1]
          reply(last ? [last] : [])
          return
        }
        this.livePolls++
        if (offset !== undefined) {
          this.#queue = this.#queue.filter((u) => u.update_id >= offset)
        }
        if (this.#queue.length > 0 || timeout === 0) {
          reply([...this.#queue])
          return
        }
        await new Promise<void>((resolveWait) => {
          const timer = setTimeout(done, Math.min(timeout * 1000, 2000))
          const wake = () => done()
          const onClose = () => done()
          let finished = false
          const self = this
          function done() {
            if (finished) return
            finished = true
            clearTimeout(timer)
            self.#waiters.delete(wake)
            req.off('close', onClose)
            resolveWait()
          }
          this.#waiters.add(wake)
          req.once('close', onClose)
        })
        if (res.writableEnded) return
        if (offset !== undefined) this.#queue = this.#queue.filter((u) => u.update_id >= offset)
        reply([...this.#queue])
        return
      }
      case 'sendMessage': {
        const id = ++this.#nextMsgId
        const chatId = body.chat_id as number
        const replyParams = body.reply_parameters as { message_id?: number } | undefined
        this.sent.push({
          id,
          chat_id: chatId,
          text: body.text as string,
          reply_markup: body.reply_markup as InlineKeyboardMarkup | undefined,
          reply_to: replyParams?.message_id,
        })
        reply({ message_id: id, chat: { id: chatId, type: 'private' } })
        return
      }
      case 'editMessageText':
        this.edits.push({
          message_id: body.message_id as number,
          chat_id: body.chat_id as number,
          text: body.text as string,
          reply_markup: body.reply_markup as InlineKeyboardMarkup | undefined,
        })
        reply(true)
        return
      case 'editMessageReplyMarkup':
        reply(true)
        return
      case 'answerCallbackQuery':
        this.callbacks.push({
          callback_query_id: body.callback_query_id as string,
          text: body.text as string | undefined,
        })
        reply(true)
        return
      default:
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error_code: 404, description: `unknown method ${method}` }))
    }
  }
}

let worldCount = 0

export class World {
  readonly bin: string
  readonly dir: string
  readonly sock: string
  readonly work: string
  readonly tmuxName: string
  readonly env: NodeJS.ProcessEnv
  readonly sessionId = '1a000000-0000-7000-8000-000000000001'
  readonly ownerId = 555111
  readonly botToken = '123456:TEST_BOT_TOKEN'
  readonly mockTg: MockTelegramServer

  servePort = 0
  credentialId = ''
  tmagToken = ''
  #bridges: ChildProcess[] = []

  constructor() {
    this.bin = buildBinaries()
    this.dir = mkdtempSync(join(tmpdir(), 'tmag-tg-e2e-'))
    this.sock = mkdtempSync('/tmp/tte-') // short path for macOS 103-byte unix socket limit
    this.work = join(this.dir, 'api')
    mkdirSync(this.work, { recursive: true })
    writeFileSync(join(this.work, 'out'), '')
    this.tmuxName = `tg${process.pid}-${++worldCount}`
    const { TMUX: _, TMUX_PANE: __, ...rest } = process.env
    this.env = {
      ...rest,
      PATH: `${this.bin}:${process.env.PATH}`,
      TMUX_TMPDIR: this.sock,
      TMAG_STATE_DIR: join(this.sock, 'state'),
      TMAG_AUTH_DIR: join(this.dir, 'auth'),
      SHELL: '/bin/sh',
    }
    this.mockTg = new MockTelegramServer(this.botToken)
  }

  async init(): Promise<void> {
    this.servePort = await freePort()
    await this.mockTg.start()

    this.tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'main', '-x', '160', '-y', '45', '/bin/sh')
    const fakeEnv = [
      `TMAG_BIN=${join(this.bin, 'tmag')}`,
      `FAKE_SESSION=${this.sessionId}`,
      'FAKE_HOOKS=1',
      'FAKE_ANSWER=1',
      'FAKE_KEYS=1',
      'FAKE_INBOX=1',
      'FAKE_TURN_MS=400',
      `FAKE_OUT=${join(this.work, 'out')}`,
    ]
    this.tmux(
      'new-window',
      '-d',
      '-n',
      'api',
      '-c',
      this.work,
      ...fakeEnv.flatMap((e) => ['-e', e]),
      join(this.bin, 'claude'),
    )
    this.tmux(
      'new-window',
      '-d',
      '-n',
      'serve',
      `exec ${join(this.bin, 'tmag')} serve --addr 127.0.0.1:${this.servePort}`,
    )

    await waitFor(
      async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${this.servePort}/v2/info`)
          return res.status === 401 || res.ok
        } catch {
          return false
        }
      },
      15_000,
      'tmag serve ready',
    )

    const issued = JSON.parse(this.person('tmag auth issue telegram --json')) as {
      credential: { id: string; token: string }
    }
    this.credentialId = issued.credential.id
    this.tmagToken = issued.credential.token

    await waitFor(() => this.sessionState() === 'idle', 15_000, 'fake claude idle')
  }

  tmux(...args: string[]): string {
    return execFileSync('tmux', ['-L', this.tmuxName, ...args], { env: this.env, encoding: 'utf8' }).trim()
  }

  // person runs a tmag command inside the private tmux server outside the test's
  // process tree (in case the test itself runs under an agent).
  person(command: string): string {
    const out = join(this.dir, `person-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.out`)
    try {
      this.tmux('run-shell', `${command} > ${out} 2>&1`)
    } catch (err) {
      const body = readFileSync(out, 'utf8')
      throw new Error(`${command} failed: ${body}`, { cause: err })
    }
    return readFileSync(out, 'utf8')
  }

  sessionState(): string | undefined {
    const doc = JSON.parse(this.person('tmag list --json')) as { sessions: { id: string; state: string }[] }
    return doc.sessions.find((s) => s.id === this.sessionId)?.state
  }

  openRequests(): { id: string; kind: string }[] {
    const doc = JSON.parse(this.person('tmag list --json')) as {
      sessions: { id: string; requests?: { id: string; kind: string }[] }[]
    }
    return doc.sessions.find((s) => s.id === this.sessionId)?.requests ?? []
  }

  said(): string[] {
    return readFileSync(join(this.work, 'out'), 'utf8').trimEnd().split('\n').filter(Boolean)
  }

  async startBridge(extraEnv: Record<string, string> = {}): Promise<{
    proc: ChildProcess
    stderr: () => string
    exitCode: () => number | null
  }> {
    const cli = process.env.TMAG_TELEGRAM_CLI
    const [cmd, args] = cli ? [cli, []] : [process.execPath, [join(packageRoot, 'src/cli.ts')]]
    let stderr = ''
    let exitCode: number | null = null
    const proc = spawn(cmd, args, {
      env: {
        ...this.env,
        TELEGRAM_BOT_TOKEN: this.botToken,
        TELEGRAM_USER_ID: String(this.ownerId),
        TELEGRAM_API_BASE: this.mockTg.baseUrl,
        TMAG_URL: `http://127.0.0.1:${this.servePort}`,
        TMAG_TOKEN: this.tmagToken,
        TMAG_CLIENT_URL: 'https://box.tail1234.ts.net',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8')
    })
    proc.on('exit', (code) => {
      exitCode = code
    })
    this.#bridges.push(proc)

    const pollsBefore = this.mockTg.livePolls
    await waitFor(
      () => stderr.includes('connected to') && this.mockTg.livePolls > pollsBefore,
      15_000,
      `tmag-telegram ready (stderr: ${stderr})`,
    )
    return { proc, stderr: () => stderr, exitCode: () => exitCode }
  }

  async close(): Promise<void> {
    for (const p of this.#bridges) {
      if (p.exitCode === null) {
        p.kill('SIGTERM')
        await new Promise<void>((r) => p.once('exit', () => r()))
      }
    }
    this.#bridges = []
    await this.mockTg.close()
    try {
      this.tmux('kill-server')
    } catch {
      // already gone
    }
    rmSync(this.sock, { recursive: true, force: true })
    rmSync(this.dir, { recursive: true, force: true })
  }
}

export async function waitFor(ok: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (
      await Promise.resolve()
        .then(ok)
        .catch(() => false)
    )
      return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`timed out waiting for ${what}`)
}
