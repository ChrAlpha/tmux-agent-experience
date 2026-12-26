// Core Telegram <-> tmag/http/v2 bridge:
// - Subscribes to /v2/watch and keeps a live View of sessions and panes
// - Posts permission/question/plan cards and finished-turn summaries
// - Automatically strips buttons when requests resolve outside Telegram
// - Enforces strict private-chat single-user allowlist (TELEGRAM_USER_ID)
// - Routes inline button taps, reply-to prompts and /list, /send, /stop, /help

import { randomBytes } from 'node:crypto'
import type { Request, Session, WatchDoc } from './contract.ts'
import {
  clientLink,
  clientMarkup,
  escapeHtml,
  formatFinishedMessage,
  formatHelp,
  formatRequestCard,
  formatSessionList,
  truncate,
} from './format.ts'
import type {
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  TelegramCallbackQuery,
  TelegramClient,
  TelegramMessage,
  TelegramUpdate,
} from './telegram.ts'
import { TelegramError } from './telegram.ts'
import type { TmagClient } from './tmag.ts'
import { Failure } from './tmag.ts'
import type { View } from './view.ts'
import { apply, can, collected, empty, label, sessionKey, stoppable, targetOf } from './view.ts'

export interface BridgeOptions {
  userId: number
  clientUrl?: string
  tmag: TmagClient
  telegram: TelegramClient
  log?: (line: string) => void
  pollTimeoutSec?: number
  replyRetryDelaysMs?: readonly number[]
  backoffMs?: readonly number[]
  editRetryMs?: readonly number[]
  answerCheckDelaysMs?: readonly number[]
  maxRateLimitRetries?: number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

interface CardState {
  reqKey: string
  sessionKey: string
  sessionId: string
  agent: string
  requestId: string
  kind: string
  baseHtml: string
  clientUrl: string | undefined
  messageId: number | undefined
  acting: boolean
  /** Set while a delayed external-Answer probe loop is active for this card. */
  probing: boolean
  /** Set when an external Answer event arrives while acting is true. */
  recheckAfterAct: boolean
  /** Set once an inline Stop turn succeeded so watch closure reports interruption. */
  interrupted: boolean
  /** Set synchronously once req.id disappears from /v2/watch. */
  gone: boolean
  /** Set once the terminal resolution edit has run (or no message was ever sent). */
  closed: boolean
  tokens: string[]
}

interface ActionToken {
  kind: 'allow' | 'deny' | 'interrupt'
  reqKey: string
  sessionKey: string
  sessionId: string
  requestId: string
  messageId: number | undefined
  used?: boolean
}

interface MessageRoute {
  sessionKey: string
  sessionId: string
  agent: string
}

const MAX_TOKENS = 512
const MAX_ROUTES = 512
const DEFAULT_REPLY_RETRIES = [400, 800]
const DEFAULT_BACKOFF = [1000, 2000, 4000, 8000, 15_000]
const DEFAULT_EDIT_RETRIES = [500, 1000, 2000]
const DEFAULT_ANSWER_CHECKS = [150, 500, 1500, 4000]
const DEFAULT_MAX_429_RETRIES = 3

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function requestKey(s: Session, req: Request): string {
  return `${sessionKey(s.agent, s.id)}/${req.id}`
}

function isRequestOpen(view: View, card: Pick<CardState, 'sessionKey' | 'requestId'>): boolean {
  const s = view.sessions.get(card.sessionKey)
  return !!s && s.requests.some((r) => r.id === card.requestId)
}

function isUnknownOutcome(err: unknown): boolean {
  if (!(err instanceof Failure)) return false
  return (
    err.code === 'timeout' ||
    err.code === 'network' ||
    err.code === 'receipt' ||
    err.code === 'backend' ||
    err.status === 502 ||
    err.status === 504
  )
}

function isRequestAbsentError(err: unknown): boolean {
  if (!(err instanceof Failure)) return false
  return err.code === 'not_found' || err.code === 'ended' || err.code === 'refused:changed'
}

function isRequestResolvedError(err: unknown): boolean {
  return isRequestAbsentError(err) || (err instanceof Failure && err.code === 'refused:unsupported')
}

function isTransientTelegramError(err: unknown): boolean {
  if (!(err instanceof TelegramError)) return false
  return err.status === 0 || err.status >= 500
}

export class Bridge {
  readonly #bootId = randomBytes(4).toString('hex')
  readonly #userId: number
  readonly #clientUrl: string | undefined
  readonly #tmag: TmagClient
  readonly #telegram: TelegramClient
  readonly #log: (line: string) => void
  readonly #pollTimeoutSec: number
  readonly #replyRetryDelaysMs: readonly number[]
  readonly #backoffMs: readonly number[]
  readonly #editRetryMs: readonly number[]
  readonly #answerCheckDelaysMs: readonly number[]
  readonly #maxRateLimitRetries: number
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>

  #view: View = empty
  #seeded = false
  #cursor: string | undefined
  #nextToken = 0
  /** Tracks every request for its entire lifetime in s.requests to prevent re-posting on panes/events. */
  #cards = new Map<string, CardState>()
  #chains = new Map<string, Promise<void>>()
  #tokens = new Map<string, ActionToken>()
  #routes = new Map<number, MessageRoute>()
  #notifiedTurns = new Map<string, string>()
  #inFlight = new Set<Promise<void>>()

  constructor(opts: BridgeOptions) {
    this.#userId = opts.userId
    this.#clientUrl = opts.clientUrl
    this.#tmag = opts.tmag
    this.#telegram = opts.telegram
    this.#log = opts.log ?? ((line) => console.error(`tmag-telegram: ${line}`))
    this.#pollTimeoutSec = opts.pollTimeoutSec ?? 30
    this.#replyRetryDelaysMs = opts.replyRetryDelaysMs ?? DEFAULT_REPLY_RETRIES
    this.#backoffMs = opts.backoffMs ?? DEFAULT_BACKOFF
    this.#editRetryMs = opts.editRetryMs ?? DEFAULT_EDIT_RETRIES
    this.#answerCheckDelaysMs = opts.answerCheckDelaysMs ?? DEFAULT_ANSWER_CHECKS
    this.#maxRateLimitRetries = opts.maxRateLimitRetries ?? DEFAULT_MAX_429_RETRIES
    this.#sleep = opts.sleep ?? defaultSleep
  }

  get view(): View {
    return this.#view
  }

  // run drains pending offline Telegram updates before entering the watch and
  // long-poll loops, stopping on signal abort or an unrecoverable 401.
  async run(signal: AbortSignal): Promise<void> {
    const initialOffset = await this.drainUpdates(signal)
    if (signal.aborted) return

    const fatal = new AbortController()
    const onOuterAbort = () => fatal.abort(signal.reason)
    signal.addEventListener('abort', onOuterAbort, { once: true })
    if (signal.aborted) fatal.abort(signal.reason)

    let fatalErr: Error | undefined
    const fail = (err: Error) => {
      if (!fatalErr) fatalErr = err
      fatal.abort(err)
    }

    try {
      await Promise.all([this.#watchLoop(fatal.signal, fail), this.#pollLoop(initialOffset, fatal.signal, fail)])
    } finally {
      signal.removeEventListener('abort', onOuterAbort)
      await Promise.allSettled([...this.#inFlight, ...this.#chains.values()])
    }
    if (fatalErr) throw fatalErr
  }

  // drainUpdates retries until Telegram explicitly confirms the current offset
  // so offline commands are never replayed after a transient startup error.
  async drainUpdates(signal: AbortSignal): Promise<number | undefined> {
    let attempt = 0
    while (!signal.aborted) {
      try {
        const stale = await this.#telegram.getUpdates({ offset: -1, timeout: 0 }, signal)
        const last = stale[stale.length - 1]
        return last ? last.update_id + 1 : undefined
      } catch (err) {
        if (signal.aborted) return undefined
        if (err instanceof TelegramError && err.status === 401) throw err
        let delay = this.#backoffMs[Math.min(attempt, this.#backoffMs.length - 1)] ?? 15_000
        if (err instanceof TelegramError && err.retryAfter !== undefined) {
          delay = Math.max(err.retryAfter, 0.05) * 1000
        }
        this.#log(`waiting to drain pending Telegram updates: ${(err as Error).message}`)
        attempt++
        await this.#sleep(delay, signal)
      }
    }
    return undefined
  }

  // applyWatchDoc folds one WatchDoc into the live view and schedules any
  // Telegram card posts, reconciliations or finished-turn alerts.
  applyWatchDoc(doc: WatchDoc, signal: AbortSignal): void {
    const prev = this.#view
    const next = apply(prev, doc)
    this.#view = next

    if (!this.#seeded) {
      if (doc.type === 'snapshot') {
        for (const [k, s] of next.sessions) {
          if (s.state === 'idle' && s.turn) this.#notifiedTurns.set(k, s.turn)
        }
        this.#seeded = true
        this.#reconcileRequests(next, signal)
      }
      return
    }

    for (const k of this.#notifiedTurns.keys()) {
      if (!next.sessions.has(k)) this.#notifiedTurns.delete(k)
    }

    this.#reconcileRequests(next, signal)
    if (doc.type === 'event' && doc.event.event === 'Answer' && doc.event.request) {
      this.#scheduleExternalAnswerCheck(doc.event.agent, doc.event.session, doc.event.request, signal)
    }
    this.#reconcileFinished(prev, next, signal)
  }

  async handleUpdate(update: TelegramUpdate, signal: AbortSignal): Promise<void> {
    if (update.callback_query) {
      await this.#handleCallback(update.callback_query, signal)
      return
    }
    if (update.message) {
      await this.#handleMessage(update.message, signal)
    }
  }

  async waitIdle(): Promise<void> {
    while (this.#inFlight.size > 0 || this.#chains.size > 0) {
      await Promise.allSettled([...this.#inFlight, ...this.#chains.values()])
    }
  }

  #track(task: Promise<void>): void {
    this.#inFlight.add(task)
    void task.finally(() => this.#inFlight.delete(task))
  }

  #enqueueCard(reqKey: string, fn: () => Promise<void>): void {
    const prev = this.#chains.get(reqKey) ?? Promise.resolve()
    const next = prev
      .then(fn)
      .catch((err) => {
        if ((err as { name?: string })?.name !== 'AbortError') {
          this.#log(`card ${reqKey}: ${(err as Error).message}`)
        }
      })
      .finally(() => {
        if (this.#chains.get(reqKey) === next) this.#chains.delete(reqKey)
      })
    this.#chains.set(reqKey, next)
  }

  // Retries Telegram writes ONLY on explicit 429 (honoring the full retry_after
  // cooldown with cancellable sleep and bounded attempts), and additionally
  // retries transient network/5xx errors when idempotent (edits).
  async #callTelegramWithRetry<T>(
    signal: AbortSignal,
    opts: { idempotent: boolean; shouldContinue?: () => boolean },
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    let rateRetries = 0
    let transientRetries = 0
    for (;;) {
      if (signal.aborted || (opts.shouldContinue && !opts.shouldContinue())) return undefined
      try {
        return await fn()
      } catch (err) {
        if (signal.aborted) throw err
        if (err instanceof TelegramError && err.status === 429 && rateRetries < this.#maxRateLimitRetries) {
          const waitSec = err.retryAfter ?? 1
          const waitMs = Math.max(waitSec, 0.05) * 1000
          rateRetries++
          await this.#sleep(waitMs, signal)
          continue
        }
        if (opts.idempotent && isTransientTelegramError(err) && transientRetries < this.#editRetryMs.length) {
          const waitMs = this.#editRetryMs[transientRetries] ?? 1000
          transientRetries++
          await this.#sleep(waitMs, signal)
          continue
        }
        throw err
      }
    }
  }

  async #watchLoop(signal: AbortSignal, fail: (err: Error) => void): Promise<void> {
    let attempt = 0
    while (!signal.aborted) {
      try {
        await this.#tmag.watch({
          since: this.#cursor,
          signal,
          onAlive: () => {
            attempt = 0
          },
          onDoc: (doc, cursor) => {
            if (cursor) this.#cursor = cursor
            this.applyWatchDoc(doc, signal)
          },
        })
      } catch (err) {
        if (signal.aborted) return
        if (err instanceof Failure && err.status === 401) {
          fail(new Error(`tmag credential rejected (401): ${err.message}`))
          return
        }
        this.#log(`watch disconnected: ${(err as Error).message}`)
      }
      if (signal.aborted) return
      const delay = this.#backoffMs[Math.min(attempt, this.#backoffMs.length - 1)] ?? 15_000
      attempt++
      await this.#sleep(delay, signal)
    }
  }

  async #pollLoop(initialOffset: number | undefined, signal: AbortSignal, fail: (err: Error) => void): Promise<void> {
    let offset = initialOffset
    let attempt = 0
    while (!signal.aborted) {
      try {
        const updates = await this.#telegram.getUpdates({ offset, timeout: this.#pollTimeoutSec }, signal)
        attempt = 0
        for (const update of updates) {
          offset = update.update_id + 1
          this.#track(
            this.handleUpdate(update, signal).catch((err) => {
              if (!signal.aborted) this.#log(`update ${update.update_id}: ${(err as Error).message}`)
            }),
          )
        }
      } catch (err) {
        if (signal.aborted) return
        if (err instanceof TelegramError && err.status === 401) {
          fail(new Error(`Telegram bot token rejected (401): ${err.message}`))
          return
        }
        let delay = this.#backoffMs[Math.min(attempt, this.#backoffMs.length - 1)] ?? 15_000
        if (err instanceof TelegramError && err.retryAfter !== undefined) {
          delay = Math.max(err.retryAfter, 0.05) * 1000
        }
        this.#log(`poll error: ${(err as Error).message}`)
        attempt++
        await this.#sleep(delay, signal)
      }
    }
  }

  #reconcileRequests(next: View, signal: AbortSignal): void {
    const liveKeys = new Set<string>()
    for (const s of next.sessions.values()) {
      for (const req of s.requests) {
        const rk = requestKey(s, req)
        liveKeys.add(rk)
        if (!this.#cards.has(rk)) {
          const card: CardState = {
            reqKey: rk,
            sessionKey: sessionKey(s.agent, s.id),
            sessionId: s.id,
            agent: s.agent,
            requestId: req.id,
            kind: req.kind,
            baseHtml: '',
            clientUrl: clientLink(this.#clientUrl, s.id, req.id),
            messageId: undefined,
            acting: false,
            probing: false,
            recheckAfterAct: false,
            interrupted: false,
            gone: false,
            closed: false,
            tokens: [],
          }
          this.#cards.set(rk, card)
          this.#enqueueCard(rk, () => this.#postRequestCard(card, s, req, signal))
        }
      }
    }

    for (const [rk, card] of this.#cards) {
      if (liveKeys.has(rk)) continue
      if (card.gone) continue
      // Synchronously invalidate controls before any async edit runs so a
      // competing button tap cannot dispatch on a vanished request.
      card.gone = true
      this.#dropCardTokens(card)
      const sessionStillLive = next.sessions.has(card.sessionKey)
      this.#enqueueCard(rk, () => this.#resolveCardFromWatch(card, sessionStillLive, signal))
    }
  }

  // Codex retains a service-answered request in s.requests while the tool runs
  // and logs Answer before daemon delivery completes, emitting no second Answer
  // on success. Probe /v2/request over a short bounded schedule so one Answer
  // event settles the card once confirmed absent while preserving failed deliveries.
  #scheduleExternalAnswerCheck(agent: string, sid: string, reqId: string, signal: AbortSignal): void {
    const rk = `${sessionKey(agent, sid)}/${reqId}`
    const card = this.#cards.get(rk)
    if (!card || card.closed || card.gone) return
    if (card.acting) {
      card.recheckAfterAct = true
      return
    }
    if (card.probing) return
    card.probing = true
    this.#track(
      this.#probeExternalAnswer(card, signal).finally(() => {
        card.probing = false
      }),
    )
  }

  async #probeExternalAnswer(card: CardState, signal: AbortSignal): Promise<void> {
    for (const delay of this.#answerCheckDelaysMs) {
      await this.#sleep(delay, signal)
      if (signal.aborted || card.closed || card.gone) return
      if (card.acting) {
        card.recheckAfterAct = true
        return
      }
      const s = this.#view.sessions.get(card.sessionKey)
      if (!s) return
      try {
        await this.#tmag.request(targetOf(this.#view, s), card.requestId, signal)
        // Still pending in the daemon / hook: try next check window.
      } catch (err) {
        if (signal.aborted || card.closed || card.gone) return
        if (card.acting) {
          card.recheckAfterAct = true
          return
        }
        if (isRequestResolvedError(err)) {
          this.#enqueueCard(card.reqKey, () => this.#settleCard(card, '<i>Resolved outside Telegram</i>', true, signal))
          return
        }
        return
      }
    }
  }

  #finishActing(card: CardState, signal: AbortSignal): void {
    card.acting = false
    if (signal.aborted || card.closed) return
    if (card.gone || !isRequestOpen(this.#view, card)) {
      const live = this.#view.sessions.has(card.sessionKey)
      const footer = !live
        ? '<i>Session ended</i>'
        : card.interrupted
          ? '<i>Turn interrupted</i>'
          : '<i>Resolved outside Telegram</i>'
      this.#enqueueCard(card.reqKey, () => this.#settleCard(card, footer, live, signal))
      return
    }
    if (card.recheckAfterAct) {
      card.recheckAfterAct = false
      if (!card.probing) {
        card.probing = true
        this.#track(
          this.#probeExternalAnswer(card, signal).finally(() => {
            card.probing = false
          }),
        )
      }
    }
  }

  async #postRequestCard(card: CardState, initialSession: Session, req: Request, signal: AbortSignal): Promise<void> {
    if (signal.aborted || card.closed || card.gone) {
      this.#cleanupIfGone(card)
      return
    }
    const current = this.#view.sessions.get(card.sessionKey) ?? initialSession
    const target = targetOf(this.#view, current)

    let input: Record<string, unknown> | undefined
    let detailsLoaded = false
    let readOnlyNote: string | undefined
    try {
      const doc = await this.#tmag.request(target, req.id, signal)
      input = doc.input
      detailsLoaded = true
    } catch (err) {
      if (signal.aborted) return
      if (card.gone || !isRequestOpen(this.#view, card)) {
        card.closed = true
        this.#cleanupIfGone(card)
        return
      }
      if (err instanceof Failure && err.code === 'refused:unsupported') {
        readOnlyNote = 'Cannot answer remotely — decide in tmux.'
      } else {
        readOnlyNote = 'Could not load request details — inspect in tmux or tmag-client.'
        this.#log(`could not fetch request details for ${req.id}: ${(err as Error).message}`)
      }
    }

    if (signal.aborted || card.closed || card.gone || !isRequestOpen(this.#view, card)) {
      card.closed = true
      this.#cleanupIfGone(card)
      return
    }

    const s = this.#view.sessions.get(card.sessionKey) ?? current
    // Gate inline Allow/Deny on both capability and a verified detail read so
    // unavailable hooks or missing tool inputs never show blind action buttons.
    // Keep card.closed false so read-only cards still update on resolution or exit.
    const answerable = req.kind === 'permission' && can(s, 'answer') && detailsLoaded
    card.baseHtml = formatRequestCard(this.#view, s, req, input, answerable, readOnlyNote)
    const markup = this.#buildCardMarkup(card, s, req, answerable)

    let sent: TelegramMessage | undefined
    try {
      sent = await this.#callTelegramWithRetry(
        signal,
        { idempotent: false, shouldContinue: () => !card.closed && !card.gone && isRequestOpen(this.#view, card) },
        () =>
          this.#telegram.sendMessage(
            {
              chat_id: this.#userId,
              text: card.baseHtml,
              parse_mode: 'HTML',
              reply_markup: markup,
            },
            signal,
          ),
      )
    } catch (err) {
      this.#dropCardTokens(card)
      this.#cards.delete(card.reqKey)
      throw err
    }

    if (!sent) {
      this.#dropCardTokens(card)
      card.closed = true
      this.#cleanupIfGone(card)
      return
    }

    card.messageId = sent.message_id
    for (const tok of card.tokens) {
      const entry = this.#tokens.get(tok)
      if (entry) entry.messageId = sent.message_id
    }
    setBounded(
      this.#routes,
      sent.message_id,
      { sessionKey: card.sessionKey, sessionId: card.sessionId, agent: card.agent },
      MAX_ROUTES,
    )
  }

  #buildCardMarkup(card: CardState, s: Session, req: Request, answerable: boolean): InlineKeyboardMarkup {
    const rows: InlineKeyboardButton[][] = []
    if (req.kind === 'permission' && answerable) {
      const allowTok = this.#issueToken({
        kind: 'allow',
        reqKey: card.reqKey,
        sessionKey: card.sessionKey,
        sessionId: card.sessionId,
        requestId: card.requestId,
        messageId: undefined,
      })
      const denyTok = this.#issueToken({
        kind: 'deny',
        reqKey: card.reqKey,
        sessionKey: card.sessionKey,
        sessionId: card.sessionId,
        requestId: card.requestId,
        messageId: undefined,
      })
      card.tokens.push(allowTok, denyTok)
      rows.push([
        { text: 'Allow', callback_data: allowTok },
        { text: 'Deny', callback_data: denyTok },
      ])
    }

    const row2: InlineKeyboardButton[] = []
    if (req.kind === 'permission' && answerable && stoppable(s)) {
      const stopTok = this.#issueToken({
        kind: 'interrupt',
        reqKey: card.reqKey,
        sessionKey: card.sessionKey,
        sessionId: card.sessionId,
        requestId: card.requestId,
        messageId: undefined,
      })
      card.tokens.push(stopTok)
      row2.push({ text: 'Stop turn', callback_data: stopTok })
    }
    if (card.clientUrl) {
      row2.push({ text: 'Open in tmag-client', url: card.clientUrl })
    }
    if (row2.length) rows.push(row2)
    return { inline_keyboard: rows }
  }

  #issueToken(entry: ActionToken): string {
    const prefix = entry.kind === 'allow' ? 'a' : entry.kind === 'deny' ? 'd' : 'x'
    const tok = `${this.#bootId}:${prefix}:${++this.#nextToken}`
    setBounded(this.#tokens, tok, entry, MAX_TOKENS)
    return tok
  }

  #dropCardTokens(card: CardState): void {
    for (const tok of card.tokens) this.#tokens.delete(tok)
    card.tokens = []
  }

  #cleanupIfGone(card: CardState): void {
    if (card.gone && this.#cards.get(card.reqKey) === card) {
      this.#cards.delete(card.reqKey)
    }
  }

  async #resolveCardFromWatch(card: CardState, sessionStillLive: boolean, signal: AbortSignal): Promise<void> {
    if (card.acting) return
    if (card.closed) {
      this.#cleanupIfGone(card)
      return
    }
    const footer = !sessionStillLive
      ? '<i>Session ended</i>'
      : card.interrupted
        ? '<i>Turn interrupted</i>'
        : '<i>Resolved outside Telegram</i>'
    await this.#settleCard(card, footer, sessionStillLive, signal)
  }

  // Strips inline action buttons and writes the terminal footer while keeping
  // the card record in #cards until req.id leaves s.requests (so retained
  // requests are never re-posted on later panes/events).
  async #settleCard(card: CardState, footerHtml: string, keepLink: boolean, signal: AbortSignal): Promise<void> {
    if (card.closed) {
      this.#cleanupIfGone(card)
      return
    }
    card.closed = true
    this.#dropCardTokens(card)
    if (card.messageId !== undefined && !signal.aborted) {
      const msgId = card.messageId
      const markup = clientMarkup(keepLink ? card.clientUrl : undefined)
      try {
        await this.#callTelegramWithRetry(signal, { idempotent: true }, () =>
          this.#telegram.editMessageText(
            {
              chat_id: this.#userId,
              message_id: msgId,
              text: `${card.baseHtml}\n\n${footerHtml}`,
              parse_mode: 'HTML',
              reply_markup: markup,
            },
            signal,
          ),
        )
      } catch (err) {
        if (!signal.aborted) this.#log(`could not edit card ${card.reqKey}: ${(err as Error).message}`)
      }
    }
    this.#cleanupIfGone(card)
  }

  #reconcileFinished(prev: View, next: View, signal: AbortSignal): void {
    for (const [k, s] of next.sessions) {
      if (s.state !== 'idle') continue
      if (collected(s)) {
        if (s.turn) this.#notifiedTurns.set(k, s.turn)
        continue
      }
      if (s.turn) {
        if (this.#notifiedTurns.get(k) === s.turn) continue
        this.#notifiedTurns.set(k, s.turn)
        this.#track(this.#notifyFinished(s, signal))
      } else if (prev.sessions.get(k)?.state === 'working') {
        this.#track(this.#notifyFinished(s, signal))
      }
    }
  }

  async #notifyFinished(s: Session, signal: AbortSignal): Promise<void> {
    const target = targetOf(this.#view, s)
    let replyText = ''
    for (let i = 0; i <= this.#replyRetryDelaysMs.length; i++) {
      if (signal.aborted) return
      try {
        if (s.turn) {
          // Fetch this exact turn so a newer turn's reply can never leak into
          // an earlier turn's finished alert.
          const text = await this.#tmag.readTurn(target, s.turn, signal)
          if (text) {
            replyText = text
            break
          }
        } else {
          const doc = await this.#tmag.readLast(target, signal)
          if (doc.text) {
            replyText = doc.text
            break
          }
        }
      } catch (err) {
        if (signal.aborted) return
        const retryable = err instanceof Failure && (err.code === 'no_reply' || err.code === 'not_found')
        if (!retryable || i === this.#replyRetryDelaysMs.length) break
      }
      const delay = this.#replyRetryDelaysMs[i]
      if (delay !== undefined) await this.#sleep(delay, signal)
    }
    if (signal.aborted) return

    const url = clientLink(this.#clientUrl, s.id)
    try {
      const sent = await this.#callTelegramWithRetry(signal, { idempotent: false }, () =>
        this.#telegram.sendMessage(
          {
            chat_id: this.#userId,
            text: formatFinishedMessage(this.#view, s, replyText),
            parse_mode: 'HTML',
            reply_markup: clientMarkup(url),
          },
          signal,
        ),
      )
      if (sent) {
        setBounded(
          this.#routes,
          sent.message_id,
          { sessionKey: sessionKey(s.agent, s.id), sessionId: s.id, agent: s.agent },
          MAX_ROUTES,
        )
      }
    } catch (err) {
      if (!signal.aborted) this.#log(`finished alert for ${s.id}: ${(err as Error).message}`)
    }
  }

  async #answerToast(cbId: string, text: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    try {
      await this.#callTelegramWithRetry(signal, { idempotent: false }, () =>
        this.#telegram.answerCallbackQuery({ callback_query_id: cbId, text }, signal),
      )
    } catch (err) {
      if (!signal.aborted) this.#log(`callback ack ${cbId}: ${(err as Error).message}`)
    }
  }

  async #expireCallback(cb: TelegramCallbackQuery, signal: AbortSignal): Promise<void> {
    await this.#answerToast(cb.id, 'Button expired — run /list to see active sessions.', signal)
    if (cb.message && !signal.aborted) {
      const msgId = cb.message.message_id
      await this.#callTelegramWithRetry(signal, { idempotent: true }, () =>
        this.#telegram.editMessageReplyMarkup(
          { chat_id: this.#userId, message_id: msgId, reply_markup: { inline_keyboard: [] } },
          signal,
        ),
      ).catch(() => {})
    }
  }

  async #handleCallback(cb: TelegramCallbackQuery, signal: AbortSignal): Promise<void> {
    // Strict private-chat single-user gate: silently ignore everything else.
    if (cb.from.id !== this.#userId || cb.message?.chat.type !== 'private' || cb.message.chat.id !== this.#userId) {
      return
    }
    const data = cb.data ?? ''
    const token = this.#tokens.get(data)
    // Require exact message_id match so a button on an older message can never
    // trigger or consume a live token on a newer card.
    if (!token || token.messageId === undefined || cb.message.message_id !== token.messageId) {
      await this.#expireCallback(cb, signal)
      return
    }

    const card = this.#cards.get(token.reqKey)
    if (!card || card.closed || card.gone) {
      this.#tokens.delete(data)
      await this.#answerToast(cb.id, 'Already resolved.', signal)
      return
    }

    if (card.acting) {
      await this.#answerToast(cb.id, 'Already handling…', signal)
      return
    }

    if (token.kind === 'interrupt') {
      await this.#handleInterruptButton(cb, token, card, signal)
      return
    }

    card.acting = true
    const decision = token.kind
    const current = this.#view.sessions.get(card.sessionKey)
    const target = current ? targetOf(this.#view, current) : card.sessionId

    let actErr: unknown
    try {
      await this.#tmag.act({ verb: 'answer', target, request: card.requestId, decision }, signal)
    } catch (err) {
      actErr = err
    }

    if (actErr) {
      if (signal.aborted) {
        card.acting = false
        return
      }
      const code = actErr instanceof Failure ? actErr.code : ''
      const toast = isUnknownOutcome(actErr)
        ? 'Outcome unknown — check /list before retrying.'
        : code === 'refused:unsupported'
          ? 'Cannot answer remotely — decide in tmux.'
          : truncate(actErr instanceof Error ? actErr.message : String(actErr), 180)
      if (code === 'refused:unsupported') {
        card.acting = false
        this.#enqueueCard(card.reqKey, () =>
          this.#settleCard(card, '<i>Cannot answer remotely — decide in tmux</i>', true, signal),
        )
      } else if (code === 'not_found' || code === 'ended' || code === 'refused:changed') {
        card.acting = false
        const live = this.#view.sessions.has(card.sessionKey)
        this.#enqueueCard(card.reqKey, () =>
          this.#settleCard(card, live ? '<i>Resolved outside Telegram</i>' : '<i>Session ended</i>', live, signal),
        )
      } else {
        this.#finishActing(card, signal)
      }
      await this.#answerToast(cb.id, toast, signal)
      return
    }

    const toast = decision === 'allow' ? 'Allowed' : 'Denied'
    const footer = decision === 'allow' ? '<b>Allowed</b>' : '<b>Denied</b>'
    // Keep card.acting true while settling so a concurrent /v2/watch event
    // cannot overwrite the Telegram outcome with "Resolved outside Telegram".
    this.#enqueueCard(card.reqKey, async () => {
      try {
        await this.#settleCard(card, footer, true, signal)
      } finally {
        card.acting = false
      }
    })
    await this.#answerToast(cb.id, toast, signal)
  }

  async #handleInterruptButton(
    cb: TelegramCallbackQuery,
    token: ActionToken,
    card: CardState,
    signal: AbortSignal,
  ): Promise<void> {
    if (token.used) {
      await this.#answerToast(cb.id, 'Interrupt already sent.', signal)
      return
    }
    if (!isRequestOpen(this.#view, card)) {
      await this.#answerToast(cb.id, 'Already resolved.', signal)
      return
    }
    card.acting = true
    token.used = true
    const current = this.#view.sessions.get(card.sessionKey)
    const target = current ? targetOf(this.#view, current) : card.sessionId

    // Recheck pending status via /v2/request before interrupting so a stale
    // watch cannot interrupt a later turn; keep this separate from tmag.act so
    // a read timeout is never mistaken for an uncertain interrupt.
    let probeErr: unknown
    try {
      await this.#tmag.request(target, card.requestId, signal)
    } catch (err) {
      probeErr = err
    }
    if (signal.aborted) {
      card.acting = false
      return
    }
    if (probeErr) {
      token.used = false
      const absent = isRequestAbsentError(probeErr)
      const unsupported = probeErr instanceof Failure && probeErr.code === 'refused:unsupported'
      const toast = absent
        ? 'Already resolved.'
        : unsupported
          ? 'Cannot answer remotely — decide in tmux.'
          : truncate(probeErr instanceof Error ? probeErr.message : String(probeErr), 180)
      if (absent) {
        card.acting = false
        const live = this.#view.sessions.has(card.sessionKey)
        this.#enqueueCard(card.reqKey, () =>
          this.#settleCard(card, live ? '<i>Resolved outside Telegram</i>' : '<i>Session ended</i>', live, signal),
        )
      } else if (unsupported) {
        card.acting = false
        this.#enqueueCard(card.reqKey, () =>
          this.#settleCard(card, '<i>Cannot answer remotely — decide in tmux</i>', true, signal),
        )
      } else {
        this.#finishActing(card, signal)
      }
      await this.#answerToast(cb.id, toast, signal)
      return
    }

    if (card.gone || card.closed || !isRequestOpen(this.#view, card)) {
      token.used = false
      this.#finishActing(card, signal)
      await this.#answerToast(cb.id, 'Already resolved.', signal)
      return
    }

    let actErr: unknown
    try {
      await this.#tmag.act({ verb: 'interrupt', target }, signal)
    } catch (err) {
      actErr = err
    }

    if (signal.aborted) {
      card.acting = false
      return
    }

    if (actErr) {
      const code = actErr instanceof Failure ? actErr.code : ''
      const unknown = isUnknownOutcome(actErr)
      if (!unknown && !isRequestResolvedError(actErr)) {
        token.used = false
      }
      const toast = unknown
        ? 'Outcome unknown — check /list before retrying.'
        : code === 'not_found' || code === 'ended'
          ? 'Already resolved.'
          : truncate(actErr instanceof Error ? actErr.message : String(actErr), 180)
      if (code === 'not_found' || code === 'ended') {
        card.acting = false
        const live = this.#view.sessions.has(card.sessionKey)
        this.#enqueueCard(card.reqKey, () =>
          this.#settleCard(card, live ? '<i>Resolved outside Telegram</i>' : '<i>Session ended</i>', live, signal),
        )
      } else {
        this.#finishActing(card, signal)
      }
      await this.#answerToast(cb.id, toast, signal)
      return
    }

    card.interrupted = true
    this.#finishActing(card, signal)
    await this.#answerToast(cb.id, 'Interrupt sent.', signal)
  }

  async #handleMessage(msg: TelegramMessage, signal: AbortSignal): Promise<void> {
    // Strict private-chat single-user gate: silently ignore group chats, bots and other users.
    if (
      msg.chat.type !== 'private' ||
      msg.chat.id !== this.#userId ||
      msg.from?.id !== this.#userId ||
      msg.from.is_bot
    ) {
      return
    }
    const text = msg.text?.trim() ?? ''
    if (!text) return

    if (text.startsWith('/')) {
      await this.#handleCommand(msg, text, signal)
      return
    }

    const replyId = msg.reply_to_message?.message_id
    if (replyId !== undefined) {
      const route = this.#routes.get(replyId)
      if (!route) {
        await this.#replyText(
          msg.message_id,
          'That message is no longer tracked (bridge may have restarted). Use /list and /send &lt;id&gt; &lt;prompt&gt;.',
          signal,
        )
        return
      }
      const s = this.#view.sessions.get(route.sessionKey)
      if (!s) {
        await this.#replyText(msg.message_id, 'That session has ended. Run /list to see active sessions.', signal)
        return
      }
      await this.#sendPrompt(
        msg.message_id,
        targetOf(this.#view, s),
        `${s.agent} · ${label(this.#view, s)}`,
        text,
        s,
        signal,
      )
      return
    }

    // Never guess which session a plain un-replied message is meant for.
    await this.#replyText(
      msg.message_id,
      'Reply to a session message to send a prompt, or use /send &lt;id&gt; &lt;prompt&gt;. Run /list to see active sessions.',
      signal,
    )
  }

  async #handleCommand(msg: TelegramMessage, raw: string, signal: AbortSignal): Promise<void> {
    const match = /^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(raw)
    if (!match) return
    const cmd = (match[1] ?? '').toLowerCase()
    const rest = (match[2] ?? '').trim()

    switch (cmd) {
      case 'start':
      case 'help':
        await this.#replyText(msg.message_id, formatHelp(this.#clientUrl), signal)
        return
      case 'list':
        await this.#replyText(msg.message_id, formatSessionList(this.#view), signal)
        return
      case 'send': {
        const argMatch = /^(\S+)\s+([\s\S]+)$/.exec(rest)
        if (!argMatch) {
          await this.#replyText(msg.message_id, 'Usage: <code>/send &lt;id&gt; &lt;prompt&gt;</code>', signal)
          return
        }
        const target = argMatch[1] ?? ''
        const prompt = (argMatch[2] ?? '').trim()
        await this.#sendPrompt(msg.message_id, target, target, prompt, undefined, signal)
        return
      }
      case 'stop': {
        const target = rest.split(/\s+/)[0] ?? ''
        if (!target) {
          await this.#replyText(msg.message_id, 'Usage: <code>/stop &lt;id&gt;</code>', signal)
          return
        }
        let actErr: unknown
        try {
          await this.#tmag.act({ verb: 'interrupt', target }, signal)
        } catch (err) {
          actErr = err
        }
        if (signal.aborted) return
        if (actErr) {
          const reply = isUnknownOutcome(actErr)
            ? 'Interrupt outcome unknown — check /list before retrying.'
            : `Could not stop: ${escapeHtml(truncate(actErr instanceof Error ? actErr.message : String(actErr), 400))}`
          await this.#replyText(msg.message_id, reply, signal)
          return
        }
        await this.#replyText(msg.message_id, `Interrupt sent to <code>${escapeHtml(target)}</code>.`, signal)
        return
      }
      default:
        await this.#replyText(
          msg.message_id,
          `Unknown command <code>/${escapeHtml(cmd)}</code>. Run /help to see available commands.`,
          signal,
        )
    }
  }

  async #sendPrompt(
    replyToId: number,
    target: string,
    displayName: string,
    prompt: string,
    knownSession: Session | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    if (!prompt) {
      await this.#replyText(replyToId, 'Prompt cannot be empty.', signal)
      return
    }
    if (prompt.toLowerCase().startsWith('[tmag]')) {
      await this.#replyText(replyToId, 'A prompt may not start with <code>[tmag]</code>.', signal)
      return
    }
    let receipt: Record<string, unknown> | undefined
    let actErr: unknown
    try {
      receipt = await this.#tmag.act({ verb: 'send', target, text: prompt }, signal)
    } catch (err) {
      actErr = err
    }
    if (signal.aborted) return
    if (actErr) {
      const reply = isUnknownOutcome(actErr)
        ? 'Send outcome unknown — check /list before retrying.'
        : `Could not send: ${escapeHtml(truncate(actErr instanceof Error ? actErr.message : String(actErr), 400))}`
      await this.#replyText(replyToId, reply, signal)
      return
    }
    const sessionDoc = receipt?.session as { id?: string; agent?: string } | undefined
    const sent = await this.#replyText(replyToId, `Sent to <b>${escapeHtml(displayName)}</b>.`, signal)
    const sid = knownSession?.id ?? sessionDoc?.id
    const agent = knownSession?.agent ?? sessionDoc?.agent
    if (sent && sid && agent) {
      setBounded(
        this.#routes,
        sent.message_id,
        { sessionKey: sessionKey(agent, sid), sessionId: sid, agent },
        MAX_ROUTES,
      )
    }
  }

  async #replyText(replyToId: number, html: string, signal: AbortSignal): Promise<TelegramMessage | undefined> {
    if (signal.aborted) return undefined
    try {
      return await this.#callTelegramWithRetry(signal, { idempotent: false }, () =>
        this.#telegram.sendMessage(
          {
            chat_id: this.#userId,
            text: html,
            parse_mode: 'HTML',
            reply_parameters: { message_id: replyToId },
          },
          signal,
        ),
      )
    } catch (err) {
      if (!signal.aborted) this.#log(`reply to ${replyToId}: ${(err as Error).message}`)
      return undefined
    }
  }
}
