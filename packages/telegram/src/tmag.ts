// Client for tmag/http/v2: info, request, read --last, act and /v2/watch SSE.
// Control actions are never retried automatically on timeout or network error.

import type { Action, ErrorDoc, InfoDoc, LastReadDoc, RequestDoc, TurnDoc, WatchDoc } from './contract.ts'
import { parseSSE } from './sse.ts'

// Deadlines mirror packages/client/src/api.ts and internal/serve bounds.
const deadlines = {
  info: 17_000,
  read: 135_000,
  act: 150_000,
}

export class Failure extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface WatchHandlers {
  since: string | undefined
  signal: AbortSignal
  onDoc(doc: WatchDoc, cursor: string | undefined): void
  onAlive(): void
}

export interface TmagClient {
  info(signal?: AbortSignal): Promise<InfoDoc>
  request(target: string, requestId: string, signal?: AbortSignal): Promise<RequestDoc>
  readLast(target: string, signal?: AbortSignal): Promise<LastReadDoc>
  readTurn(target: string, turnId: string, signal?: AbortSignal): Promise<string | undefined>
  act(action: Action, signal?: AbortSignal): Promise<Record<string, unknown>>
  watch(handlers: WatchHandlers): Promise<void>
}

const isErrorDoc = (doc: unknown): doc is ErrorDoc =>
  typeof doc === 'object' && doc !== null && typeof (doc as ErrorDoc).error?.code === 'string'

async function readFailure(res: Response, path: string): Promise<Failure> {
  const doc: unknown = await res.json().catch(() => null)
  if (isErrorDoc(doc)) return new Failure(res.status, doc.error.code, doc.error.message)
  return new Failure(res.status, 'http', `tmag serve returned HTTP ${res.status} on ${path}`)
}

async function within<T>(
  ms: number,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const ctl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctl.abort()
  }, ms)
  const onAbort = () => ctl.abort(signal?.reason)
  signal?.addEventListener('abort', onAbort)
  if (signal?.aborted) onAbort()
  try {
    return await run(ctl.signal)
  } catch (err) {
    if (timedOut && !signal?.aborted) {
      throw new Failure(0, 'timeout', `tmag serve did not answer within ${ms / 1000}s`)
    }
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export class HttpTmagClient implements TmagClient {
  readonly base: string
  readonly #token: string

  constructor(base: string, token: string) {
    this.base = base.replace(/\/+$/, '')
    this.#token = token
  }

  #headers(extra?: Record<string, string>): Record<string, string> {
    return { Authorization: `Bearer ${this.#token}`, ...extra }
  }

  async #fetch(path: string, init: RequestInit): Promise<Response> {
    let res: Response
    try {
      res = await fetch(`${this.base}${path}`, {
        ...init,
        headers: this.#headers(init.headers as Record<string, string>),
      })
    } catch (err) {
      if (init.signal?.aborted) throw err
      const msg = err instanceof Error ? err.message : String(err)
      throw new Failure(0, 'network', `could not reach tmag serve: ${msg}`)
    }
    if (!res.ok) throw await readFailure(res, path.split('?')[0] ?? path)
    return res
  }

  info(signal?: AbortSignal): Promise<InfoDoc> {
    return within(deadlines.info, signal, async (s) => {
      const res = await this.#fetch('/v2/info', { signal: s })
      return (await res.json()) as InfoDoc
    })
  }

  request(target: string, requestId: string, signal?: AbortSignal): Promise<RequestDoc> {
    const q = new URLSearchParams({ target, request: requestId })
    return within(deadlines.read, signal, async (s) => {
      const res = await this.#fetch(`/v2/request?${q}`, { signal: s })
      return (await res.json()) as RequestDoc
    })
  }

  readLast(target: string, signal?: AbortSignal): Promise<LastReadDoc> {
    const q = new URLSearchParams({ target, last: '1' })
    return within(deadlines.read, signal, async (s) => {
      const res = await this.#fetch(`/v2/read?${q}`, { signal: s })
      return (await res.json()) as LastReadDoc
    })
  }

  readTurn(target: string, turnId: string, signal?: AbortSignal): Promise<string | undefined> {
    const q = new URLSearchParams({ target, turn: turnId })
    return within(deadlines.read, signal, async (s) => {
      const res = await this.#fetch(`/v2/read?${q}`, { signal: s })
      const doc = (await res.json()) as TurnDoc
      const found = doc.turns?.find((t) => t.id === turnId)
      return typeof found?.reply === 'string' ? found.reply : undefined
    })
  }

  act(action: Action, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return within(deadlines.act, signal, async (s) => {
      const res = await this.#fetch('/v2/act', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action),
        signal: s,
      })
      const doc = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (doc?.schema !== 'tmag/v2' || typeof doc.seq !== 'number' || typeof doc.via !== 'string' || !doc.via) {
        throw new Failure(res.status, 'receipt', 'tmag serve answered without a readable receipt')
      }
      return doc
    })
  }

  async watch(h: WatchHandlers): Promise<void> {
    const q = h.since ? `?since=${encodeURIComponent(h.since)}` : ''
    let res: Response
    try {
      res = await this.#fetch(`/v2/watch${q}`, { signal: h.signal })
    } catch (err) {
      if (h.signal.aborted) return
      throw err
    }
    if (!res.body) throw new Failure(0, 'network', 'watch stream had no body')
    try {
      for await (const frame of parseSSE(res.body)) {
        if (h.signal.aborted) return
        h.onAlive()
        if (frame.event === 'doc') {
          h.onDoc(JSON.parse(frame.data) as WatchDoc, frame.id || undefined)
        }
      }
    } catch (err) {
      if (!h.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err)
        throw new Failure(0, 'network', `watch stream broke: ${msg}`)
      }
    }
  }
}
