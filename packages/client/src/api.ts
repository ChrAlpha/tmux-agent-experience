// The tmag/http/v2 contract, which a computer's tmag serve answers under
// `base/v2/` on the page's own origin: `/v2/` for the computer that serves
// the page, `/NAME/v2/` for another, which the server in front of the page
// proxies to it. Every request but pairing proves the credential pairing
// issued, in the Authorization header and never in a URL. Every request but
// the watch has a deadline, a little over the time tmag serve takes at most
// to answer it: past it, nothing answered.

import { EventSourceParserStream } from 'eventsource-parser/stream'
import type { Action, Credential, ErrorDoc, PairDoc, WatchDoc } from './contract'

// What tmag serve takes at most to answer (internal/serve): 5 s to admit a
// request's credential; then 2 s to read tmux's options for info, 2 min to
// run a read or a control action, or 5 s to pair or change credentials. It
// reads a request's body within 10 s, and admits an action's credential
// again, within 5 s, once it read it. The network has 10 s more.
const admit = 5_000
const command = 120_000
const body = 10_000
const store = 5_000
const slack = 10_000

/** How long the page waits for each kind of request before it takes the answer as lost. */
export const deadlines = {
  info: admit + 2_000 + slack,
  credentials: admit + slack,
  read: admit + command + slack,
  act: admit + body + admit + command + slack,
  pair: body + store + slack,
  change: admit + body + store + slack,
}

// Failure is a refused or failed request: the HTTP status (0 when nothing
// answered), the code and message of the error document when there is one,
// and that document.
export class Failure extends Error {
  readonly status: number
  readonly code: string
  readonly doc: ErrorDoc | undefined
  constructor(status: number, code: string, message: string, doc?: ErrorDoc) {
    super(message)
    this.status = status
    this.code = code
    this.doc = doc
  }
}

const isError = (doc: unknown): doc is ErrorDoc =>
  typeof doc === 'object' && doc !== null && typeof (doc as ErrorDoc).error?.code === 'string'

async function failure(res: Response, path: string): Promise<Failure> {
  const doc: unknown = await res.json().catch(() => null)
  if (isError(doc)) return new Failure(res.status, doc.error.code, doc.error.message, doc)
  return new Failure(res.status, 'http', `no tmag serve answered ${path} (HTTP ${res.status})`)
}

// request fetches a path and fails with what tmag serve said, or with what
// kept it from answering. An aborted request fails with the abort.
async function request(path: string, init: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(path, { cache: 'no-store', ...init })
  } catch (err) {
    if (init.signal?.aborted) throw err
    throw new Failure(0, 'network', `the computer did not answer: ${(err as Error).message}`)
  }
  if (!res.ok) throw await failure(res, path.split('?')[0] ?? path)
  return res
}

// within runs a request, its answer read whole, by a deadline: past it the
// request ends, and fails as one the computer did not answer. One the
// caller aborts fails with the abort.
async function within<T>(ms: number, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>) {
  const ctl = new AbortController()
  let late = false
  const timer = setTimeout(() => {
    late = true
    ctl.abort()
  }, ms)
  const abort = () => ctl.abort(signal?.reason)
  signal?.addEventListener('abort', abort)
  if (signal?.aborted) abort()
  try {
    return await run(ctl.signal)
  } catch (err) {
    if (late && !signal?.aborted) throw new Failure(0, 'network', `the computer did not answer within ${ms / 1000} s`)
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })
const json = { 'Content-Type': 'application/json' }

// get reads a resource (info, list, inspect, request, read, changes, dirs or
// credentials) of the computer at base, with its parameters. An answer that
// breaks off on the way failed as one nothing answered: a phone's network
// drops as readily while a body comes as before its headers.
export function get<T>(
  base: string,
  token: string,
  resource: string,
  params: Record<string, string | number>,
  signal?: AbortSignal,
): Promise<T> {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  const deadline = resource === 'info' || resource === 'credentials' ? deadlines[resource] : deadlines.read
  return within(deadline, signal, async (signal) => {
    const res = await request(`${base}/v2/${resource}${query.size ? `?${query}` : ''}`, {
      headers: bearer(token),
      signal,
    })
    let body: string
    try {
      body = await res.text()
    } catch (err) {
      if (signal.aborted) throw err
      throw new Failure(0, 'network', `the computer's answer broke off: ${(err as Error).message}`)
    }
    return JSON.parse(body) as T
  })
}

// act runs a control verb on the computer at base, and returns what tmag
// reported of it. A lost answer, or one that does not come by its
// deadline, is an unknown outcome: the caller reconciles with the watch and
// never tries again by itself.
export function act<T = unknown>(base: string, token: string, action: Action): Promise<T> {
  return within(deadlines.act, undefined, async (signal) => {
    const res = await request(`${base}/v2/act`, {
      method: 'POST',
      headers: { ...bearer(token), ...json },
      body: JSON.stringify(action),
      signal,
    })
    const doc = await res.json().catch(() => null)
    // A jump changes no session and logs nothing: it names the pane it
    // shows and the client that shows it, and no seq.
    if (action.verb === 'jump') {
      if (doc?.schema === 'tmag/v2' && typeof doc.pane?.id === 'string' && typeof doc.client === 'string')
        return doc as T
      throw new Failure(res.status, 'receipt', 'the computer answered without a readable tmag receipt')
    }
    if (doc?.schema === 'tmag/v2' && typeof doc.seq === 'number') {
      // A start names its session; one that opened an agent's picker of
      // conversations names its pane, and no session yet.
      const matchesVerb =
        action.verb === 'start'
          ? typeof doc.dir === 'string' &&
            (action.resume
              ? doc.resume === true && typeof doc.pane?.id === 'string'
              : typeof doc.session?.id === 'string' && doc.session.id !== '')
          : typeof doc.via === 'string' && doc.via !== ''
      if (matchesVerb) return doc as T
    }
    throw new Failure(res.status, 'receipt', 'the computer answered without a readable tmag receipt')
  })
}

// post asks the computer at base to change its credentials (pair another
// device, or revoke one), on behalf of the request's credential, and
// returns its receipt, which receipt recognizes. A lost answer, or one
// without a receipt, is an unknown outcome, which the caller reads the
// credentials again to learn, and never tries again by itself.
export function post<T>(
  base: string,
  token: string,
  resource: string,
  body: unknown,
  receipt: (doc: Partial<T>) => boolean,
): Promise<T> {
  return within(deadlines.change, undefined, async (signal) => {
    const res = await request(`${base}/v2/${resource}`, {
      method: 'POST',
      headers: { ...bearer(token), ...json },
      body: JSON.stringify(body),
      signal,
    })
    const doc = await res.json().catch(() => null)
    if (doc?.schema === 'tmag/http/v2' && receipt(doc)) return doc as T
    throw new Failure(res.status, 'receipt', 'the computer answered without a readable receipt')
  })
}

// pair redeems a code from `tmag auth pair` on the computer at base, for a
// credential of its own.
export function pair(base: string, code: string): Promise<Credential> {
  return within(deadlines.pair, undefined, async (signal) => {
    const res = await request(`${base}/v2/pair`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ code }),
      signal,
    })
    const { id, label, token } = ((await res.json()) as PairDoc).credential
    return { id, label, token }
  })
}

export interface Watcher {
  /** The cursor to resume after, if any. */
  since: string | null
  signal: AbortSignal
  /** Each watch document, with the cursor it advances to, if it does. */
  onDoc(doc: WatchDoc, cursor: string | undefined): void
  /** Each frame, keepalives included: the stream is alive. */
  onAlive(): void
}

// watch follows the computer's /v2/watch until the stream ends or w.signal
// aborts it.
export async function watch(base: string, token: string, w: Watcher): Promise<void> {
  const query = w.since ? `?since=${encodeURIComponent(w.since)}` : ''
  let res: Response
  try {
    res = await request(`${base}/v2/watch${query}`, { headers: bearer(token), signal: w.signal })
  } catch (err) {
    if (w.signal.aborted) return
    throw err
  }
  if (!res.body) throw new Failure(0, 'network', 'the stream had no body')
  const frames = res.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ onError: 'terminate' }))
    .getReader()
  try {
    for (;;) {
      const { value, done } = await frames.read()
      if (done) return
      w.onAlive()
      // An empty log's snapshot has id 0. Reconnecting without it asks
      // older servers for a fresh snapshot too.
      if (value.event === 'doc')
        w.onDoc(JSON.parse(value.data) as WatchDoc, value.id === '0' ? undefined : value.id || undefined)
    }
  } catch (err) {
    if (!w.signal.aborted) throw new Failure(0, 'network', `the stream broke: ${(err as Error).message}`)
  }
}
