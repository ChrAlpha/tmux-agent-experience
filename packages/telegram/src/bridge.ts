// Core Telegram <-> tmag/http/v2 bridge:
// - Subscribes to /v2/watch and keeps a live View of sessions and panes
// - Posts permission/question/plan cards and finished-turn summaries
// - Automatically strips buttons when requests resolve outside Telegram
// - Enforces strict private-chat single-user allowlist (TELEGRAM_USER_ID)
// - Routes inline button taps, reply-to prompts and /list, /send, /stop, /help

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
  watchSawGone: boolean
  closed: boolean
  tokens: string[]
}

interface ActionToken {
  kind: 'allow' | 'deny' | 'interrupt'
  reqKey: string
  sessionKey: string
  sessionId: string
  requestId: string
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

function sleep(ms: number, signal: AbortSignal): Promise<void> {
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

export class Bridge {
  readonly #userId: number
  readonly #clientUrl: string | undefined
  readonly #tmag: TmagClient
  readonly #telegram: TelegramClient
  readonly #log: (line: string) => void
  readonly #pollTimeoutSec: number
  readonly #replyRetryDelaysMs: readonly number[]
  readonly #backoffMs: readonly number[]

  #view: View = empty
  #seeded = false
  #cursor: string | undefined
  #nextToken = 0
  #openCards = new Map<string, CardState>()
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
  }

  get view(): View {
    return this.#view
  }

  // run starts both the /v2/watch loop and the Telegram long-poll loop until
  // signal aborts or an unrecoverable auth failure (401) occurs.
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

  // drainUpdates advances past any Telegram updates queued before startup so
  // restarting the bridge never replays stale commands or button taps.
  async drainUpdates(signal: AbortSignal): Promise<number | undefined> {
    try {
      const stale = await this.#telegram.getUpdates({ offset: -1, timeout: 0 }, signal)
      const last = stale[stale.length - 1]
      return last ? last.update_id + 1 : undefined
    } catch (err) {
      if (signal.aborted) return undefined
      if (err instanceof TelegramError && err.status === 401) throw err
      this.#log(`could not drain pending Telegram updates: ${(err as Error).message}`)
      return undefined
    }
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

    // Prune notifiedTurns for sessions that are no longer live.
    for (const k of this.#notifiedTurns.keys()) {
      if (!next.sessions.has(k)) this.#notifiedTurns.delete(k)
    }

    this.#reconcileRequests(next, signal)
    this.#reconcileFinished(prev, next, signal)
  }

  // handleUpdate processes a single Telegram update after enforcing the
  // private-chat single-user allowlist.
  async handleUpdate(update: TelegramUpdate, signal: AbortSignal): Promise<void> {
    if (update.callback_query) {
      await this.#handleCallback(update.callback_query, signal)
      return
    }
    if (update.message) {
      await this.#handleMessage(update.message, signal)
    }
  }

  // waitIdle waits for all queued card/notification tasks to settle (useful for tests).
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
      await sleep(delay, signal)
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
        if (err instanceof TelegramError && err.retryAfter) {
          delay = Math.min((err.retryAfter + 1) * 1000, 60_000)
        }
        this.#log(`poll error: ${(err as Error).message}`)
        attempt++
        await sleep(delay, signal)
      }
    }
  }

  #reconcileRequests(next: View, signal: AbortSignal): void {
    const liveKeys = new Set<string>()
    for (const s of next.sessions.values()) {
      for (const req of s.requests) {
        const rk = requestKey(s, req)
        liveKeys.add(rk)
        if (!this.#openCards.has(rk)) {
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
            watchSawGone: false,
            closed: false,
            tokens: [],
          }
          this.#openCards.set(rk, card)
          this.#enqueueCard(rk, () => this.#postRequestCard(card, s, req, signal))
        }
      }
    }

    for (const [rk, card] of this.#openCards) {
      if (liveKeys.has(rk)) continue
      const sessionStillLive = next.sessions.has(card.sessionKey)
      this.#enqueueCard(rk, () => this.#resolveCardFromWatch(card, sessionStillLive, signal))
    }
  }

  async #postRequestCard(card: CardState, initialSession: Session, req: Request, signal: AbortSignal): Promise<void> {
    if (signal.aborted || card.closed) return
    const current = this.#view.sessions.get(card.sessionKey) ?? initialSession
    const target = targetOf(this.#view, current)

    let input: Record<string, unknown> | undefined
    try {
      const doc = await this.#tmag.request(target, req.id, signal)
      input = doc.input
    } catch (err) {
      if (signal.aborted) return
      if (!isRequestOpen(this.#view, card)) {
        card.closed = true
        this.#openCards.delete(card.reqKey)
        return
      }
      this.#log(`could not fetch request details for ${req.id}: ${(err as Error).message}`)
    }

    // Re-check after async fetch: if already resolved, send nothing.
    if (signal.aborted || card.closed || !isRequestOpen(this.#view, card)) {
      card.closed = true
      this.#openCards.delete(card.reqKey)
      return
    }

    const s = this.#view.sessions.get(card.sessionKey) ?? current
    const answerable = req.kind === 'permission' && can(s, 'answer')
    card.baseHtml = formatRequestCard(this.#view, s, req, input, answerable)
    const markup = this.#buildCardMarkup(card, s, req, answerable)

    let sent: TelegramMessage
    try {
      sent = await this.#telegram.sendMessage(
        {
          chat_id: this.#userId,
          text: card.baseHtml,
          parse_mode: 'HTML',
          reply_markup: markup,
        },
        signal,
      )
    } catch (err) {
      // Release tokens and card entry on send failure so a future reconnect can retry if still open.
      this.#dropCardTokens(card)
      this.#openCards.delete(card.reqKey)
      throw err
    }

    card.messageId = sent.message_id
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
      })
      const denyTok = this.#issueToken({
        kind: 'deny',
        reqKey: card.reqKey,
        sessionKey: card.sessionKey,
        sessionId: card.sessionId,
        requestId: card.requestId,
      })
      card.tokens.push(allowTok, denyTok)
      rows.push([
        { text: 'Allow', callback_data: allowTok },
        { text: 'Deny', callback_data: denyTok },
      ])
    }

    const row2: InlineKeyboardButton[] = []
    if (req.kind === 'permission' && stoppable(s)) {
      const stopTok = this.#issueToken({
        kind: 'interrupt',
        reqKey: card.reqKey,
        sessionKey: card.sessionKey,
        sessionId: card.sessionId,
        requestId: card.requestId,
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
    const tok = `${prefix}:${++this.#nextToken}`
    setBounded(this.#tokens, tok, entry, MAX_TOKENS)
    return tok
  }

  #dropCardTokens(card: CardState): void {
    for (const tok of card.tokens) this.#tokens.delete(tok)
    card.tokens = []
  }

  async #resolveCardFromWatch(card: CardState, sessionStillLive: boolean, signal: AbortSignal): Promise<void> {
    if (card.closed) return
    if (card.acting) {
      card.watchSawGone = true
      return
    }
    const footer = sessionStillLive ? '<i>Resolved outside Telegram</i>' : '<i>Session ended</i>'
    await this.#closeCard(card, footer, sessionStillLive, signal)
  }

  async #closeCard(card: CardState, footerHtml: string, keepLink: boolean, signal: AbortSignal): Promise<void> {
    if (card.closed) return
    card.closed = true
    this.#dropCardTokens(card)
    this.#openCards.delete(card.reqKey)
    if (card.messageId === undefined || signal.aborted) return
    const markup = clientMarkup(keepLink ? card.clientUrl : undefined)
    await this.#telegram.editMessageText(
      {
        chat_id: this.#userId,
        message_id: card.messageId,
        text: `${card.baseHtml}\n\n${footerHtml}`,
        parse_mode: 'HTML',
        reply_markup: markup,
      },
      signal,
    )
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
        const doc = await this.#tmag.readLast(target, signal)
        if (!s.turn || !doc.turn || doc.turn === s.turn || i === this.#replyRetryDelaysMs.length) {
          replyText = doc.text
          break
        }
      } catch (err) {
        if (signal.aborted) return
        const retryable = err instanceof Failure && err.code === 'no_reply'
        if (!retryable || i === this.#replyRetryDelaysMs.length) break
      }
      const delay = this.#replyRetryDelaysMs[i]
      if (delay !== undefined) await sleep(delay, signal)
    }
    if (signal.aborted) return

    const url = clientLink(this.#clientUrl, s.id)
    try {
      const sent = await this.#telegram.sendMessage(
        {
          chat_id: this.#userId,
          text: formatFinishedMessage(this.#view, s, replyText),
          parse_mode: 'HTML',
          reply_markup: clientMarkup(url),
        },
        signal,
      )
      setBounded(
        this.#routes,
        sent.message_id,
        { sessionKey: sessionKey(s.agent, s.id), sessionId: s.id, agent: s.agent },
        MAX_ROUTES,
      )
    } catch (err) {
      if (!signal.aborted) this.#log(`finished alert for ${s.id}: ${(err as Error).message}`)
    }
  }

  async #handleCallback(cb: TelegramCallbackQuery, signal: AbortSignal): Promise<void> {
    // Strict private-chat single-user gate: silently ignore everything else.
    if (cb.from.id !== this.#userId || cb.message?.chat.type !== 'private' || cb.message.chat.id !== this.#userId) {
      return
    }
    const data = cb.data ?? ''
    const token = this.#tokens.get(data)
    if (!token) {
      await this.#telegram.answerCallbackQuery(
        {
          callback_query_id: cb.id,
          text: 'Button expired — run /list to see active sessions.',
        },
        signal,
      )
      if (cb.message) {
        await this.#telegram
          .editMessageReplyMarkup(
            { chat_id: this.#userId, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } },
            signal,
          )
          .catch(() => {})
      }
      return
    }

    const card = this.#openCards.get(token.reqKey)
    if (!card || card.closed) {
      this.#tokens.delete(data)
      await this.#telegram.answerCallbackQuery({ callback_query_id: cb.id, text: 'Already resolved.' }, signal)
      return
    }

    if (token.kind === 'interrupt') {
      await this.#handleInterruptButton(cb, token, card, signal)
      return
    }

    if (card.acting) {
      await this.#telegram.answerCallbackQuery({ callback_query_id: cb.id, text: 'Already handling…' }, signal)
      return
    }

    card.acting = true
    const decision = token.kind
    const current = this.#view.sessions.get(card.sessionKey)
    const target = current ? targetOf(this.#view, current) : card.sessionId

    try {
      await this.#tmag.act({ verb: 'answer', target, request: card.requestId, decision }, signal)
    } catch (err) {
      card.acting = false
      if (signal.aborted) return
      const msg = err instanceof Failure ? err.message : (err as Error).message
      const code = err instanceof Failure ? err.code : ''
      const toast =
        code === 'timeout' || code === 'network'
          ? 'Timed out — check /list before retrying.'
          : code === 'refused:unsupported'
            ? 'Cannot answer remotely — decide in tmux.'
            : truncate(msg, 180)
      await this.#telegram.answerCallbackQuery({ callback_query_id: cb.id, text: toast }, signal)

      if (card.watchSawGone || !isRequestOpen(this.#view, card) || code === 'not_found' || code === 'ended') {
        const live = this.#view.sessions.has(card.sessionKey)
        this.#enqueueCard(card.reqKey, () =>
          this.#closeCard(card, live ? '<i>Resolved outside Telegram</i>' : '<i>Session ended</i>', live, signal),
        )
      } else if (code === 'refused:unsupported') {
        this.#enqueueCard(card.reqKey, () =>
          this.#closeCard(card, '<i>Cannot answer remotely — decide in tmux</i>', true, signal),
        )
      }
      return
    }

    const toast = decision === 'allow' ? 'Allowed' : 'Denied'
    const footer = decision === 'allow' ? '<b>Allowed</b>' : '<b>Denied</b>'
    // Keep card.acting true while closing so a concurrent /v2/watch event
    // cannot overwrite the Telegram outcome with "Resolved outside Telegram".
    this.#enqueueCard(card.reqKey, () => this.#closeCard(card, footer, true, signal))
    await this.#telegram.answerCallbackQuery({ callback_query_id: cb.id, text: toast }, signal)
  }

  async #handleInterruptButton(
    cb: TelegramCallbackQuery,
    token: ActionToken,
    card: CardState,
    signal: AbortSignal,
  ): Promise<void> {
    if (token.used) {
      await this.#telegram.answerCallbackQuery({ callback_query_id: cb.id, text: 'Interrupt already sent.' }, signal)
      return
    }
    token.used = true
    const current = this.#view.sessions.get(card.sessionKey)
    const target = current ? targetOf(this.#view, current) : card.sessionId
    try {
      await this.#tmag.act({ verb: 'interrupt', target }, signal)
      await this.#telegram.answerCallbackQuery({ callback_query_id: cb.id, text: 'Interrupt sent.' }, signal)
    } catch (err) {
      token.used = false
      if (signal.aborted) return
      const msg = err instanceof Failure ? err.message : (err as Error).message
      await this.#telegram.answerCallbackQuery({ callback_query_id: cb.id, text: truncate(msg, 180) }, signal)
    }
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
        try {
          await this.#tmag.act({ verb: 'interrupt', target }, signal)
          await this.#replyText(msg.message_id, `Interrupt sent to <code>${escapeHtml(target)}</code>.`, signal)
        } catch (err) {
          if (signal.aborted) return
          const detail = err instanceof Failure ? err.message : (err as Error).message
          await this.#replyText(msg.message_id, `Could not stop: ${escapeHtml(truncate(detail, 400))}`, signal)
        }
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
    try {
      const receipt = await this.#tmag.act({ verb: 'send', target, text: prompt }, signal)
      const sessionDoc = receipt.session as { id?: string; agent?: string } | undefined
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
    } catch (err) {
      if (signal.aborted) return
      const detail = err instanceof Failure ? err.message : (err as Error).message
      await this.#replyText(replyToId, `Could not send: ${escapeHtml(truncate(detail, 400))}`, signal)
    }
  }

  async #replyText(replyToId: number, html: string, signal: AbortSignal): Promise<TelegramMessage | undefined> {
    if (signal.aborted) return undefined
    return this.#telegram.sendMessage(
      {
        chat_id: this.#userId,
        text: html,
        parse_mode: 'HTML',
        reply_parameters: { message_id: replyToId },
      },
      signal,
    )
  }
}
