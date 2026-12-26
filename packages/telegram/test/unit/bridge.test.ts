import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Bridge } from '../../src/bridge.ts'
import type { Action, InfoDoc, LastReadDoc, RequestDoc, WatchDoc } from '../../src/contract.ts'
import type {
  InlineKeyboardMarkup,
  TelegramClient,
  TelegramMessage,
  TelegramUpdate,
  TelegramUser,
} from '../../src/telegram.ts'
import { TelegramError } from '../../src/telegram.ts'
import type { TmagClient, WatchHandlers } from '../../src/tmag.ts'
import { Failure } from '../../src/tmag.ts'

const OWNER_ID = 424242

class FakeTmag implements TmagClient {
  requests = new Map<string, RequestDoc | Failure>()
  replies = new Map<string, LastReadDoc | Failure>()
  turns = new Map<string, string | Failure>()
  acts: Action[] = []
  actImpl?: (action: Action) => Promise<Record<string, unknown>>
  requestHook?: (target: string, reqId: string) => Promise<RequestDoc>
  watchImpl?: (h: WatchHandlers) => Promise<void>

  async info(): Promise<InfoDoc> {
    return { version: '0.12.0', instance: 'inst-1' }
  }

  async request(target: string, requestId: string): Promise<RequestDoc> {
    if (this.requestHook) return this.requestHook(target, requestId)
    const doc = this.requests.get(requestId)
    if (doc instanceof Failure) throw doc
    if (!doc) throw new Failure(422, 'not_found', 'no such request')
    return doc
  }

  async readLast(target: string): Promise<LastReadDoc> {
    const v = this.replies.get(target)
    if (v instanceof Failure) throw v
    if (!v) throw new Failure(422, 'no_reply', 'no reply yet')
    return v
  }

  async readTurn(_target: string, turnId: string): Promise<string | undefined> {
    const v = this.turns.get(turnId)
    if (v instanceof Failure) throw v
    if (v === undefined) throw new Failure(422, 'not_found', 'turn not found')
    return v
  }

  async act(action: Action): Promise<Record<string, unknown>> {
    this.acts.push(action)
    if (this.actImpl) return this.actImpl(action)
    return { schema: 'tmag/v2', seq: 10, via: 'hook', session: { id: action.target, agent: 'claude' } }
  }

  async watch(h: WatchHandlers): Promise<void> {
    if (this.watchImpl) return this.watchImpl(h)
    await new Promise<void>((resolve) => {
      h.signal.addEventListener('abort', () => resolve(), { once: true })
    })
  }
}

interface SentRecord {
  id: number
  chat_id: number
  text: string
  reply_markup?: InlineKeyboardMarkup
  reply_to?: number
}

class FakeTelegram implements TelegramClient {
  nextId = 100
  sent: SentRecord[] = []
  edits: { message_id: number; text: string; reply_markup?: InlineKeyboardMarkup }[] = []
  markupEdits: { message_id: number; reply_markup: InlineKeyboardMarkup }[] = []
  callbacks: { id: string; text?: string }[] = []
  staleUpdates: TelegramUpdate[] = []
  drainFailures = 0
  sendHook?: (params: { text: string }) => Promise<void>
  editHook?: (params: { message_id: number }) => Promise<void>
  answerCallbackHook?: () => Promise<void>

  async getMe(): Promise<TelegramUser> {
    return { id: 1, is_bot: true, username: 'tmag_test_bot' }
  }

  async getUpdates(params: { offset?: number; timeout: number }, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    if (params.offset === -1 && params.timeout === 0) {
      if (this.drainFailures > 0) {
        this.drainFailures--
        throw new TelegramError('getUpdates', 503, 'Service Unavailable')
      }
      const last = this.staleUpdates[this.staleUpdates.length - 1]
      return last ? [last] : []
    }
    await new Promise<void>((resolve) => {
      signal?.addEventListener('abort', () => resolve(), { once: true })
    })
    return []
  }

  async sendMessage(params: {
    chat_id: number
    text: string
    parse_mode?: 'HTML'
    reply_markup?: InlineKeyboardMarkup
    reply_parameters?: { message_id: number }
  }): Promise<TelegramMessage> {
    if (this.sendHook) await this.sendHook({ text: params.text })
    const id = ++this.nextId
    this.sent.push({
      id,
      chat_id: params.chat_id,
      text: params.text,
      reply_markup: params.reply_markup,
      reply_to: params.reply_parameters?.message_id,
    })
    return { message_id: id, chat: { id: params.chat_id, type: 'private' } }
  }

  async editMessageText(params: {
    chat_id: number
    message_id: number
    text: string
    reply_markup?: InlineKeyboardMarkup
  }): Promise<void> {
    if (this.editHook) await this.editHook({ message_id: params.message_id })
    this.edits.push({ message_id: params.message_id, text: params.text, reply_markup: params.reply_markup })
  }

  async editMessageReplyMarkup(params: {
    chat_id: number
    message_id: number
    reply_markup: InlineKeyboardMarkup
  }): Promise<void> {
    this.markupEdits.push({ message_id: params.message_id, reply_markup: params.reply_markup })
  }

  async answerCallbackQuery(params: { callback_query_id: string; text?: string }): Promise<void> {
    if (this.answerCallbackHook) await this.answerCallbackHook()
    this.callbacks.push({ id: params.callback_query_id, text: params.text })
  }
}

function makeBridge(
  tmag: FakeTmag,
  telegram: FakeTelegram,
  clientUrl?: string,
  extra?: Partial<import('../../src/bridge.ts').BridgeOptions>,
): Bridge {
  return new Bridge({
    userId: OWNER_ID,
    clientUrl,
    tmag,
    telegram,
    log: () => {},
    replyRetryDelaysMs: [5, 5],
    backoffMs: [5, 10],
    editRetryMs: [5, 10],
    answerCheckDelaysMs: [5, 5, 5],
    ...extra,
  })
}

const blockedSnap = (reqKind: string, tool?: string, reqId = 'req-1'): WatchDoc => ({
  type: 'snapshot',
  seq: 1,
  sessions: [
    {
      id: 'sess-1111',
      agent: 'claude',
      state: 'blocked',
      cwd: '/home/u/api',
      capabilities: ['send', 'interrupt', 'answer'],
      requests: [{ id: reqId, kind: reqKind, tool }],
    },
  ],
})

describe('Bridge', () => {
  it('silently ignores group chats and unauthorized users for messages and callbacks', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    await bridge.handleUpdate(
      {
        update_id: 1,
        message: { message_id: 1, chat: { id: -100999, type: 'supergroup' }, from: { id: OWNER_ID }, text: '/list' },
      },
      ctl.signal,
    )
    await bridge.handleUpdate(
      {
        update_id: 2,
        message: { message_id: 2, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: '/list' },
      },
      ctl.signal,
    )
    await bridge.handleUpdate(
      {
        update_id: 3,
        callback_query: {
          id: 'cb-1',
          from: { id: 999 },
          message: { message_id: 10, chat: { id: OWNER_ID, type: 'private' } },
          data: 'a:1',
        },
      },
      ctl.signal,
    )
    assert.equal(tg.sent.length, 0)
    assert.equal(tg.callbacks.length, 0)
    assert.equal(tmag.acts.length, 0)
  })

  it('prevents cross-restart and message-mismatched callbacks from touching live cards', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    tmag.requests.set('req-1', { request: { id: 'req-1', kind: 'permission', tool: 'Bash' }, input: { command: 'ls' } })
    const ctl = new AbortController()

    // First bridge instance posts card #101.
    const bridge1 = makeBridge(tmag, tg)
    bridge1.applyWatchDoc(blockedSnap('permission', 'Bash', 'req-1'), ctl.signal)
    await bridge1.waitIdle()
    const oldCard = tg.sent[0]
    assert.ok(oldCard)
    const oldAllow = oldCard.reply_markup?.inline_keyboard.flat().find((b) => b.text === 'Allow')?.callback_data
    assert.ok(oldAllow)

    // Second bridge instance (after restart) posts card #102 for a new request.
    tmag.requests.set('req-2', {
      request: { id: 'req-2', kind: 'permission', tool: 'Bash' },
      input: { command: 'rm -rf tmp' },
    })
    const bridge2 = makeBridge(tmag, tg)
    bridge2.applyWatchDoc(blockedSnap('permission', 'Bash', 'req-2'), ctl.signal)
    await bridge2.waitIdle()
    const newCard = tg.sent[1]
    assert.ok(newCard)
    const newAllow = newCard.reply_markup?.inline_keyboard.flat().find((b) => b.text === 'Allow')?.callback_data
    assert.ok(newAllow)
    assert.notEqual(oldAllow, newAllow)

    // Tapping the old card's Allow button on bridge2 must expire without acting.
    await bridge2.handleUpdate(
      {
        update_id: 1,
        callback_query: {
          id: 'cb-old',
          from: { id: OWNER_ID },
          message: { message_id: oldCard.id, chat: { id: OWNER_ID, type: 'private' } },
          data: oldAllow,
        },
      },
      ctl.signal,
    )
    // Even if someone replayed newAllow from a wrong message_id, it must expire without consuming newAllow.
    await bridge2.handleUpdate(
      {
        update_id: 2,
        callback_query: {
          id: 'cb-wrong-msg',
          from: { id: OWNER_ID },
          message: { message_id: oldCard.id, chat: { id: OWNER_ID, type: 'private' } },
          data: newAllow,
        },
      },
      ctl.signal,
    )
    assert.equal(tmag.acts.length, 0)
    assert.equal(tg.markupEdits.length, 2)

    // The legitimate button on newCard still works!
    await bridge2.handleUpdate(
      {
        update_id: 3,
        callback_query: {
          id: 'cb-new',
          from: { id: OWNER_ID },
          message: { message_id: newCard.id, chat: { id: OWNER_ID, type: 'private' } },
          data: newAllow,
        },
      },
      ctl.signal,
    )
    await bridge2.waitIdle()
    assert.equal(tmag.acts.length, 1)
    assert.deepEqual(tmag.acts[0], { verb: 'answer', target: 'sess-1111', request: 'req-2', decision: 'allow' })
  })

  it('handles Allow, Deny and Stop inline buttons with double-tap and disappearance guards', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    tmag.requests.set('req-1', {
      request: { id: 'req-1', kind: 'permission', tool: 'Bash' },
      tool: 'Bash',
      input: { command: 'git status', description: 'Check status' },
    })
    const bridge = makeBridge(tmag, tg, 'https://box.ts.net')
    const ctl = new AbortController()

    bridge.applyWatchDoc(blockedSnap('permission', 'Bash'), ctl.signal)
    await bridge.waitIdle()

    const card = tg.sent[0]
    assert.ok(card)
    const buttons = card.reply_markup?.inline_keyboard.flat() ?? []
    const allowBtn = buttons.find((b) => b.text === 'Allow')
    const stopBtn = buttons.find((b) => b.text === 'Stop turn')
    assert.ok(allowBtn?.callback_data && stopBtn?.callback_data)

    // Competing Allow + Stop while Allow is in flight: Stop is rejected by acting guard.
    let releaseAct: (() => void) | undefined
    tmag.actImpl = async () => {
      await new Promise<void>((r) => {
        releaseAct = r
      })
      return { schema: 'tmag/v2', seq: 2, via: 'hook' }
    }
    const tapAllow = bridge.handleUpdate(
      {
        update_id: 10,
        callback_query: {
          id: 'cb-allow-1',
          from: { id: OWNER_ID },
          message: { message_id: card.id, chat: { id: OWNER_ID, type: 'private' } },
          data: allowBtn.callback_data,
        },
      },
      ctl.signal,
    )
    const tapStop = bridge.handleUpdate(
      {
        update_id: 11,
        callback_query: {
          id: 'cb-stop-race',
          from: { id: OWNER_ID },
          message: { message_id: card.id, chat: { id: OWNER_ID, type: 'private' } },
          data: stopBtn.callback_data,
        },
      },
      ctl.signal,
    )

    // Watch resolution during answerCallbackQuery must not overwrite Allowed.
    tg.answerCallbackHook = async () => {
      tg.answerCallbackHook = undefined
      bridge.applyWatchDoc(
        {
          type: 'event',
          event: {
            seq: 3,
            time: '2026-01-01T00:00:02Z',
            agent: 'claude',
            session: 'sess-1111',
            event: 'PostToolUse',
            state: 'working',
            requests: [],
          },
        },
        ctl.signal,
      )
    }

    releaseAct?.()
    await Promise.all([tapAllow, tapStop])
    await bridge.waitIdle()

    assert.equal(tmag.acts.length, 1)
    assert.ok(tg.callbacks.some((c) => c.id === 'cb-stop-race' && c.text?.includes('Already handling')))
    assert.ok(tg.edits[0]?.text.includes('Allowed'))

    // Exercise inline Deny button on a second request.
    tmag.actImpl = undefined
    tmag.requests.set('req-deny', {
      request: { id: 'req-deny', kind: 'permission', tool: 'Bash' },
      input: { command: 'rm a' },
    })
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 4,
          time: '2026-01-01T00:00:04Z',
          agent: 'claude',
          session: 'sess-1111',
          event: 'PermissionRequest',
          state: 'blocked',
          capabilities: ['answer', 'interrupt'],
          requests: [{ id: 'req-deny', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    const denyCard = tg.sent[1]
    assert.ok(denyCard)
    const denyData = denyCard.reply_markup?.inline_keyboard.flat().find((b) => b.text === 'Deny')?.callback_data
    assert.ok(denyData)
    await bridge.handleUpdate(
      {
        update_id: 12,
        callback_query: {
          id: 'cb-deny',
          from: { id: OWNER_ID },
          message: { message_id: denyCard.id, chat: { id: OWNER_ID, type: 'private' } },
          data: denyData,
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.deepEqual(tmag.acts[1], { verb: 'answer', target: 'sess-1111', request: 'req-deny', decision: 'deny' })
    assert.ok(tg.edits.some((e) => e.message_id === denyCard.id && e.text.includes('Denied')))

    // Exercise inline Stop turn button on a third request + single-dispatch guard.
    tmag.requests.set('req-stop', {
      request: { id: 'req-stop', kind: 'permission', tool: 'Bash' },
      input: { command: 'sleep 9' },
    })
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 5,
          time: '2026-01-01T00:00:05Z',
          agent: 'claude',
          session: 'sess-1111',
          event: 'PermissionRequest',
          state: 'blocked',
          capabilities: ['answer', 'interrupt'],
          requests: [{ id: 'req-stop', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    const stopCard = tg.sent[2]
    assert.ok(stopCard)
    const stopData = stopCard.reply_markup?.inline_keyboard.flat().find((b) => b.text === 'Stop turn')?.callback_data
    assert.ok(stopData)
    await bridge.handleUpdate(
      {
        update_id: 13,
        callback_query: {
          id: 'cb-stop-1',
          from: { id: OWNER_ID },
          message: { message_id: stopCard.id, chat: { id: OWNER_ID, type: 'private' } },
          data: stopData,
        },
      },
      ctl.signal,
    )
    await bridge.handleUpdate(
      {
        update_id: 14,
        callback_query: {
          id: 'cb-stop-2',
          from: { id: OWNER_ID },
          message: { message_id: stopCard.id, chat: { id: OWNER_ID, type: 'private' } },
          data: stopData,
        },
      },
      ctl.signal,
    )
    assert.deepEqual(tmag.acts[2], { verb: 'interrupt', target: 'sess-1111' })
    assert.equal(tmag.acts.length, 3)
    assert.ok(tg.callbacks.some((c) => c.id === 'cb-stop-2' && c.text?.includes('already sent')))
  })

  it('updates read-only cards on external resolution or session exit, and settles Codex on one Answer event', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg, 'https://box.ts.net')
    const ctl = new AbortController()

    // 1. Unavailable permission (refused:unsupported) -> read-only card, no re-post on panes, edits on SessionEnd removing link.
    tmag.requests.set('req-unsup', new Failure(409, 'refused:unsupported', 'no answer hook'))
    bridge.applyWatchDoc(blockedSnap('permission', 'Bash', 'req-unsup'), ctl.signal)
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 1)
    const unsupCard = tg.sent[0]
    assert.ok(unsupCard)
    assert.equal(
      unsupCard.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data),
      false,
    )
    assert.ok(unsupCard.text.includes('Cannot answer remotely'))

    // Panes event while retained must NOT re-post.
    bridge.applyWatchDoc({ type: 'panes', panes: [] }, ctl.signal)
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 1)

    // SessionEnd MUST edit the read-only card to "Session ended" and strip the client link.
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: { seq: 2, time: '2026-01-01T00:00:02Z', agent: 'claude', session: 'sess-1111', event: 'SessionEnd' },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.edits.length, 1)
    assert.ok(tg.edits[0]?.text.includes('Session ended'))
    assert.deepEqual(tg.edits[0]?.reply_markup, { inline_keyboard: [] })

    // 2. Codex external Answer: ONE Answer event only; first probe still pending, second returns refused:changed -> settles!
    let codexProbes = 0
    tmag.requestHook = async (_target, reqId) => {
      if (reqId === 'req-codex') {
        codexProbes++
        if (codexProbes <= 2) {
          return { request: { id: 'req-codex', kind: 'permission', tool: 'Bash' }, input: { command: 'make' } }
        }
        throw new Failure(409, 'refused:changed', 'Codex daemon holds no approval')
      }
      if (reqId === 'req-still-pending') {
        return {
          request: { id: 'req-still-pending', kind: 'permission', tool: 'Bash' },
          input: { command: 'make test' },
        }
      }
      throw new Failure(422, 'not_found', 'no such request')
    }
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 3,
          time: '2026-01-01T00:00:03Z',
          agent: 'codex',
          session: 'c-1',
          event: 'PermissionRequest',
          state: 'blocked',
          capabilities: ['answer'],
          requests: [{ id: 'req-codex', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 2)

    // Emit ONE Answer event while req-codex stays in s.requests; no second Answer ever arrives.
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 4,
          time: '2026-01-01T00:00:04Z',
          agent: 'codex',
          session: 'c-1',
          event: 'Answer',
          via: 'service',
          request: 'req-codex',
          state: 'blocked',
          capabilities: ['answer'],
          requests: [{ id: 'req-codex', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.edits.length, 2)
    assert.ok(tg.edits[1]?.text.includes('Resolved outside Telegram'))
    // Retained request + panes does not re-post.
    bridge.applyWatchDoc({ type: 'panes', panes: [] }, ctl.signal)
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 2)

    // 3. Failed delivery: approval remains pending across all probe windows -> card stays live (no edit).
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 5,
          time: '2026-01-01T00:00:05Z',
          agent: 'codex',
          session: 'c-2',
          event: 'PermissionRequest',
          state: 'blocked',
          capabilities: ['answer'],
          requests: [{ id: 'req-still-pending', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 6,
          time: '2026-01-01T00:00:06Z',
          agent: 'codex',
          session: 'c-2',
          event: 'Answer',
          via: 'service',
          request: 'req-still-pending',
          state: 'blocked',
          capabilities: ['answer'],
          requests: [{ id: 'req-still-pending', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.edits.length, 2)
  })

  it('never leaks a later collected turn reply into an earlier finished alert', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    bridge.applyWatchDoc(
      { type: 'snapshot', seq: 1, sessions: [{ id: 's1', agent: 'claude', state: 'working', cwd: '/tmp/app' }] },
      ctl.signal,
    )

    // Turn A has no reply available; Turn B (collected by another agent) already has a secret reply.
    tmag.turns.set('turn-B', 'SECRET_COLLECTED_REPLY')
    tmag.replies.set('s1', { turn: 'turn-B', text: 'SECRET_COLLECTED_REPLY' })

    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 2,
          time: '2026-01-01T00:00:02Z',
          agent: 'claude',
          session: 's1',
          event: 'Stop',
          state: 'idle',
          turn: 'turn-A',
          cwd: '/tmp/app',
        },
      },
      ctl.signal,
    )
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 3,
          time: '2026-01-01T00:00:03Z',
          agent: 'claude',
          session: 's1',
          event: 'Stop',
          state: 'idle',
          turn: 'turn-B',
          answered: { to: { agent: 'codex', session: 'c1' }, turn: 'turn-B' },
          cwd: '/tmp/app',
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 1)
    assert.equal(tg.sent[0]?.text.includes('SECRET_COLLECTED_REPLY'), false)
  })

  it('separates Telegram confirmation failures from tmag.act results and reports unknown outcomes', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    // Case 1: tmag.act succeeds, Telegram confirmation fails -> must NOT report "Could not send".
    let failOnce = true
    tg.sendHook = async () => {
      if (failOnce) {
        failOnce = false
        throw new TelegramError('sendMessage', 500, 'Internal Server Error')
      }
    }
    await bridge.handleUpdate(
      {
        update_id: 1,
        message: {
          message_id: 50,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/send s1 hi',
        },
      },
      ctl.signal,
    )
    assert.equal(tmag.acts.length, 1)
    assert.equal(
      tg.sent.some((m) => m.text.includes('Could not send')),
      false,
    )

    // Case 2: tmag.act returns 502 / backend / timeout -> reports unknown outcome across send, stop and inline Stop.
    tg.sendHook = undefined
    tmag.actImpl = async () => {
      throw new Failure(502, 'http', 'bad gateway')
    }
    await bridge.handleUpdate(
      {
        update_id: 2,
        message: {
          message_id: 51,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/send s1 hi2',
        },
      },
      ctl.signal,
    )
    assert.ok(tg.sent[tg.sent.length - 1]?.text.includes('outcome unknown'))

    await bridge.handleUpdate(
      {
        update_id: 3,
        message: { message_id: 52, chat: { id: OWNER_ID, type: 'private' }, from: { id: OWNER_ID }, text: '/stop s1' },
      },
      ctl.signal,
    )
    assert.ok(tg.sent[tg.sent.length - 1]?.text.includes('outcome unknown'))

    // Inline Stop returning 502 must report unknown outcome AND keep token spent (not re-armed).
    tmag.requests.set('req-502', {
      request: { id: 'req-502', kind: 'permission', tool: 'Bash' },
      input: { command: 'ls' },
    })
    bridge.applyWatchDoc(blockedSnap('permission', 'Bash', 'req-502'), ctl.signal)
    await bridge.waitIdle()
    const card502 = tg.sent[tg.sent.length - 1]
    assert.ok(card502)
    const stop502 = card502.reply_markup?.inline_keyboard.flat().find((b) => b.text === 'Stop turn')?.callback_data
    assert.ok(stop502)
    await bridge.handleUpdate(
      {
        update_id: 4,
        callback_query: {
          id: 'cb-stop-502-1',
          from: { id: OWNER_ID },
          message: { message_id: card502.id, chat: { id: OWNER_ID, type: 'private' } },
          data: stop502,
        },
      },
      ctl.signal,
    )
    await bridge.handleUpdate(
      {
        update_id: 5,
        callback_query: {
          id: 'cb-stop-502-2',
          from: { id: OWNER_ID },
          message: { message_id: card502.id, chat: { id: OWNER_ID, type: 'private' } },
          data: stop502,
        },
      },
      ctl.signal,
    )
    assert.ok(tg.callbacks.some((c) => c.id === 'cb-stop-502-1' && c.text?.includes('Outcome unknown')))
    assert.ok(tg.callbacks.some((c) => c.id === 'cb-stop-502-2' && c.text?.includes('already sent')))
  })

  it('honors full Telegram retry_after cooldowns and settles Stop preflight racing watch removal', async () => {
    const slept: number[] = []
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg, undefined, {
      sleep: async (ms) => {
        slept.push(ms)
      },
    })
    const ctl = new AbortController()

    // 1. 120s retry_after on editMessageText must wait the full 120_000 ms (not truncated to 30s).
    tmag.requests.set('req-1', { request: { id: 'req-1', kind: 'permission', tool: 'Bash' }, input: { command: 'ls' } })
    bridge.applyWatchDoc(blockedSnap('permission', 'Bash', 'req-1'), ctl.signal)
    await bridge.waitIdle()
    let fail120 = true
    tg.editHook = async () => {
      if (fail120) {
        fail120 = false
        throw new TelegramError('editMessageText', 429, 'Too Many Requests', 120)
      }
    }
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 2,
          time: '2026-01-01T00:00:02Z',
          agent: 'claude',
          session: 'sess-1111',
          event: 'PostToolUse',
          state: 'working',
          requests: [],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(slept.includes(120_000), true)
    assert.equal(tg.edits.length, 1)

    // 2. Stop preflight racing watch removal: watch removes request while tmag.request is in flight,
    // tmag.request still succeeds -> zero interrupts dispatched AND card is settled (not stranded).
    tg.editHook = undefined
    tmag.requests.set('req-race', {
      request: { id: 'req-race', kind: 'permission', tool: 'Bash' },
      input: { command: 'ls' },
    })
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 3,
          time: '2026-01-01T00:00:03Z',
          agent: 'claude',
          session: 'sess-1111',
          event: 'PermissionRequest',
          state: 'blocked',
          capabilities: ['answer', 'interrupt'],
          requests: [{ id: 'req-race', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    const raceCard = tg.sent[1]
    assert.ok(raceCard)
    const stopRace = raceCard.reply_markup?.inline_keyboard.flat().find((b) => b.text === 'Stop turn')?.callback_data
    assert.ok(stopRace)

    tmag.requestHook = async () => {
      bridge.applyWatchDoc(
        {
          type: 'event',
          event: {
            seq: 4,
            time: '2026-01-01T00:00:04Z',
            agent: 'claude',
            session: 'sess-1111',
            event: 'PostToolUse',
            state: 'working',
            requests: [],
          },
        },
        ctl.signal,
      )
      return { request: { id: 'req-race', kind: 'permission', tool: 'Bash' }, input: { command: 'ls' } }
    }
    await bridge.handleUpdate(
      {
        update_id: 9,
        callback_query: {
          id: 'cb-stop-preflight-race',
          from: { id: OWNER_ID },
          message: { message_id: raceCard.id, chat: { id: OWNER_ID, type: 'private' } },
          data: stopRace,
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tmag.acts.length, 0)
    assert.ok(tg.edits.some((e) => e.message_id === raceCard.id && e.text.includes('Resolved outside Telegram')))
  })

  it('retries explicit 429 on send/edit and skips reposting if resolved during cooldown', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    // 429 once on permission sendMessage -> retries and succeeds.
    tmag.requests.set('req-1', {
      request: { id: 'req-1', kind: 'permission', tool: 'Bash' },
      input: { command: 'echo 1' },
    })
    let failSend = true
    tg.sendHook = async () => {
      if (failSend) {
        failSend = false
        throw new TelegramError('sendMessage', 429, 'Too Many Requests', 0.05)
      }
    }
    bridge.applyWatchDoc(blockedSnap('permission', 'Bash', 'req-1'), ctl.signal)
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 1)

    // 429 once on editMessageText after external resolution -> retries and edits cleanly.
    let failEdit = true
    tg.editHook = async () => {
      if (failEdit) {
        failEdit = false
        throw new TelegramError('editMessageText', 429, 'Too Many Requests', 0.05)
      }
    }
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 2,
          time: '2026-01-01T00:00:02Z',
          agent: 'claude',
          session: 'sess-1111',
          event: 'PostToolUse',
          state: 'working',
          requests: [],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.edits.length, 1)
    assert.ok(tg.edits[0]?.text.includes('Resolved outside Telegram'))

    // 429 on permission sendMessage when request resolves during wait -> skips posting!
    tmag.requests.set('req-2', {
      request: { id: 'req-2', kind: 'permission', tool: 'Bash' },
      input: { command: 'echo 2' },
    })
    tg.sendHook = async () => {
      tg.sendHook = undefined
      bridge.applyWatchDoc(
        {
          type: 'event',
          event: {
            seq: 4,
            time: '2026-01-01T00:00:04Z',
            agent: 'claude',
            session: 'sess-1111',
            event: 'PostToolUse',
            state: 'working',
            requests: [],
          },
        },
        ctl.signal,
      )
      throw new TelegramError('sendMessage', 429, 'Too Many Requests', 0.05)
    }
    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 3,
          time: '2026-01-01T00:00:03Z',
          agent: 'claude',
          session: 'sess-1111',
          event: 'PermissionRequest',
          state: 'blocked',
          capabilities: ['answer'],
          requests: [{ id: 'req-2', kind: 'permission', tool: 'Bash' }],
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 1, 'resolved request must not be posted after 429 wait')
  })

  it('retries failed startup drain instead of replaying queued offline commands', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    tg.drainFailures = 2
    tg.staleUpdates = [
      {
        update_id: 99,
        message: {
          message_id: 1,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/send s1 old',
        },
      },
    ]
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()
    const offset = await bridge.drainUpdates(ctl.signal)
    assert.equal(offset, 100)
    assert.equal(tg.drainFailures, 0)
    assert.equal(tmag.acts.length, 0)
  })

  it('handles questions/plans read-only, reply-to routing, /list /send /stop, and watch 401 exit', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    tmag.requests.set('req-q', {
      request: { id: 'req-q', kind: 'question', tool: 'AskUserQuestion' },
      input: { questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }] }] },
    })
    const bridge = makeBridge(tmag, tg, 'https://box.ts.net')
    const ctl = new AbortController()

    bridge.applyWatchDoc(blockedSnap('question', 'AskUserQuestion', 'req-q'), ctl.signal)
    await bridge.waitIdle()
    const qButtons = tg.sent[0]?.reply_markup?.inline_keyboard.flat() ?? []
    assert.equal(
      qButtons.some((b) => b.callback_data),
      false,
    )
    assert.equal(
      qButtons.find((b) => b.text === 'Open in tmag-client')?.url,
      'https://box.ts.net/#/s/sess-1111/r/req-q',
    )

    // Reply-to card routes send; plain un-replied message refuses to guess.
    const msgId = tg.sent[0]?.id
    assert.ok(msgId)
    await bridge.handleUpdate(
      {
        update_id: 20,
        message: {
          message_id: 500,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: 'Run tests',
          reply_to_message: { message_id: msgId },
        },
      },
      ctl.signal,
    )
    assert.deepEqual(tmag.acts[0], { verb: 'send', target: 'sess-1111', text: 'Run tests' })

    await bridge.handleUpdate(
      {
        update_id: 21,
        message: { message_id: 501, chat: { id: OWNER_ID, type: 'private' }, from: { id: OWNER_ID }, text: 'hello' },
      },
      ctl.signal,
    )
    assert.equal(tmag.acts.length, 1)
    assert.ok(tg.sent[tg.sent.length - 1]?.text.includes('Reply to a session message'))

    // /list, /send, /stop commands
    await bridge.handleUpdate(
      {
        update_id: 22,
        message: {
          message_id: 502,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/list@tmag_test_bot',
        },
      },
      ctl.signal,
    )
    assert.ok(tg.sent[tg.sent.length - 1]?.text.includes('sess-111'))

    await bridge.handleUpdate(
      {
        update_id: 23,
        message: {
          message_id: 503,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/stop sess-1111',
        },
      },
      ctl.signal,
    )
    assert.deepEqual(tmag.acts[1], { verb: 'interrupt', target: 'sess-1111' })

    // 401 on /v2/watch exits run() cleanly instead of spinning.
    tmag.watchImpl = async () => {
      throw new Failure(401, 'unauthorized', 'credential revoked')
    }
    await assert.rejects(() => bridge.run(ctl.signal), /401/)
  })
})
