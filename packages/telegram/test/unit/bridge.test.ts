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
import type { TmagClient, WatchHandlers } from '../../src/tmag.ts'
import { Failure } from '../../src/tmag.ts'

const OWNER_ID = 424242

class FakeTmag implements TmagClient {
  requests = new Map<string, RequestDoc>()
  replies = new Map<string, LastReadDoc | Failure>()
  acts: Action[] = []
  actImpl?: (action: Action) => Promise<Record<string, unknown>>
  requestHook?: (target: string, reqId: string) => Promise<RequestDoc>
  watchImpl?: (h: WatchHandlers) => Promise<void>
  readCalls = 0

  async info(): Promise<InfoDoc> {
    return { version: '0.12.0', instance: 'inst-1' }
  }

  async request(target: string, requestId: string): Promise<RequestDoc> {
    if (this.requestHook) return this.requestHook(target, requestId)
    const doc = this.requests.get(requestId)
    if (!doc) throw new Failure(422, 'not_found', 'no such request')
    return doc
  }

  async readLast(target: string): Promise<LastReadDoc> {
    this.readCalls++
    const v = this.replies.get(target)
    if (v instanceof Failure) throw v
    if (!v) throw new Failure(422, 'no_reply', 'no reply yet')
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
  sendHook?: () => Promise<void>
  answerCallbackHook?: () => Promise<void>

  async getMe(): Promise<TelegramUser> {
    return { id: 1, is_bot: true, username: 'tmag_test_bot' }
  }

  async getUpdates(params: { offset?: number; timeout: number }, signal?: AbortSignal): Promise<TelegramUpdate[]> {
    if (params.offset === -1 && params.timeout === 0) return this.staleUpdates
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
    if (this.sendHook) await this.sendHook()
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

function makeBridge(tmag: FakeTmag, telegram: FakeTelegram, clientUrl?: string): Bridge {
  return new Bridge({
    userId: OWNER_ID,
    clientUrl,
    tmag,
    telegram,
    log: () => {},
    replyRetryDelaysMs: [5, 5],
    backoffMs: [5, 10],
  })
}

const blockedSnap = (reqKind: string, tool?: string): WatchDoc => ({
  type: 'snapshot',
  seq: 1,
  sessions: [
    {
      id: 'sess-1111',
      agent: 'claude',
      state: 'blocked',
      cwd: '/home/u/api',
      capabilities: ['send', 'interrupt', 'answer'],
      requests: [{ id: 'req-1', kind: reqKind, tool }],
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

  it('posts permission cards, handles Allow button with double-tap guard, and links tmag-client', async () => {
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

    assert.equal(tg.sent.length, 1)
    const card = tg.sent[0]
    assert.ok(card)
    assert.ok(card.text.includes('git status'))
    const buttons = card.reply_markup?.inline_keyboard.flat() ?? []
    const allowBtn = buttons.find((b) => b.text === 'Allow')
    const linkBtn = buttons.find((b) => b.text === 'Open in tmag-client')
    assert.ok(allowBtn?.callback_data)
    assert.equal(linkBtn?.url, 'https://box.ts.net/#/s/sess-1111/r/req-1')

    // Simulate slow POST /v2/act so a second tap arrives while first is in flight.
    let releaseAct: (() => void) | undefined
    tmag.actImpl = async () => {
      await new Promise<void>((r) => {
        releaseAct = r
      })
      return { schema: 'tmag/v2', seq: 2, via: 'hook' }
    }

    const tap1 = bridge.handleUpdate(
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
    const tap2 = bridge.handleUpdate(
      {
        update_id: 11,
        callback_query: {
          id: 'cb-allow-2',
          from: { id: OWNER_ID },
          message: { message_id: card.id, chat: { id: OWNER_ID, type: 'private' } },
          data: allowBtn.callback_data,
        },
      },
      ctl.signal,
    )

    // Also simulate watch observing request resolved while act is still returning.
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

    // Also fire watch resolution during answerCallbackQuery (after act returns)
    // to ensure Allowed is never overwritten by "Resolved outside Telegram".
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
    await Promise.all([tap1, tap2])
    await bridge.waitIdle()

    assert.equal(tmag.acts.length, 1)
    assert.deepEqual(tmag.acts[0], { verb: 'answer', target: 'sess-1111', request: 'req-1', decision: 'allow' })
    assert.ok(tg.callbacks.some((c) => c.id === 'cb-allow-2' && c.text?.includes('Already handling')))
    assert.equal(tg.edits.length, 1)
    assert.ok(tg.edits[0]?.text.includes('Allowed'))
    assert.equal(
      tg.edits[0]?.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data),
      false,
    )
  })

  it('strips buttons when a request is resolved outside Telegram', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    tmag.requests.set('req-1', { request: { id: 'req-1', kind: 'permission', tool: 'Bash' }, input: { command: 'ls' } })
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    bridge.applyWatchDoc(blockedSnap('permission', 'Bash'), ctl.signal)
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 1)

    bridge.applyWatchDoc(
      {
        type: 'event',
        event: {
          seq: 2,
          time: '2026-01-01T00:00:03Z',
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
    assert.deepEqual(tg.edits[0]?.reply_markup, { inline_keyboard: [] })
  })

  it('skips posting if request resolves while fetching details, and edits if resolved during sendMessage', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    // Case 1: resolves while GET /v2/request is in flight -> never sends to Telegram.
    tmag.requestHook = async () => {
      bridge.applyWatchDoc(
        {
          type: 'event',
          event: {
            seq: 2,
            time: '2026-01-01T00:00:02Z',
            agent: 'claude',
            session: 'sess-1111',
            event: 'Stop',
            state: 'idle',
            requests: [],
          },
        },
        ctl.signal,
      )
      return { request: { id: 'req-1', kind: 'permission', tool: 'Bash' }, input: { command: 'ls' } }
    }
    bridge.applyWatchDoc(blockedSnap('permission', 'Bash'), ctl.signal)
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 0)

    // Case 2: resolves while sendMessage is in flight -> edit runs right after sendMessage finishes.
    tmag.requestHook = undefined
    tmag.requests.set('req-2', {
      request: { id: 'req-2', kind: 'permission', tool: 'Bash' },
      input: { command: 'pwd' },
    })
    tg.sendHook = async () => {
      tg.sendHook = undefined
      bridge.applyWatchDoc(
        {
          type: 'event',
          event: { seq: 4, time: '2026-01-01T00:00:04Z', agent: 'claude', session: 'sess-1111', event: 'SessionEnd' },
        },
        ctl.signal,
      )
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
    assert.equal(tg.sent.length, 1)
    assert.equal(tg.edits.length, 1)
    assert.ok(tg.edits[0]?.text.includes('Session ended'))
  })

  it('posts read-only summaries with client link (no Allow/Deny) for questions and plans', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    tmag.requests.set('req-1', {
      request: { id: 'req-1', kind: 'question', tool: 'AskUserQuestion' },
      input: { questions: [{ question: 'Deploy?', options: [{ label: 'Yes' }] }] },
    })
    const bridge = makeBridge(tmag, tg, 'https://box.ts.net')
    const ctl = new AbortController()

    bridge.applyWatchDoc(blockedSnap('question', 'AskUserQuestion'), ctl.signal)
    await bridge.waitIdle()

    const buttons = tg.sent[0]?.reply_markup?.inline_keyboard.flat() ?? []
    assert.equal(
      buttons.some((b) => b.callback_data),
      false,
    )
    assert.equal(buttons.find((b) => b.text === 'Open in tmag-client')?.url, 'https://box.ts.net/#/s/sess-1111/r/req-1')
  })

  it('suppresses initial idle sessions and agent-collected turns, but notifies user turns and errors', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    // Initial snapshot has an idle session -> must NOT spam finished alert.
    bridge.applyWatchDoc(
      {
        type: 'snapshot',
        seq: 1,
        sessions: [{ id: 's1', agent: 'claude', state: 'idle', turn: 't0', cwd: '/tmp/app' }],
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 0)

    // Turn answered for another agent without error -> suppressed.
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
          turn: 't1',
          answered: { to: { agent: 'codex', session: 'c1' }, turn: 't1' },
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 0)

    // Turn for the person -> retries once on no_reply, then sends finished alert.
    let attempts = 0
    tmag.readLast = async () => {
      attempts++
      if (attempts === 1) throw new Failure(422, 'no_reply', 'not flushed yet')
      return { turn: 't2', text: 'All tests passed.' }
    }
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
          turn: 't2',
          cwd: '/tmp/app',
        },
      },
      ctl.signal,
    )
    await bridge.waitIdle()
    assert.equal(tg.sent.length, 1)
    const finished = tg.sent[0]
    assert.ok(finished)
    assert.ok(finished.text.includes('All tests passed.'))

    // Reply-to that finished message sends a prompt to s1.
    await bridge.handleUpdate(
      {
        update_id: 20,
        message: {
          message_id: 500,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: 'Now lint it',
          reply_to_message: { message_id: finished.id },
        },
      },
      ctl.signal,
    )
    assert.deepEqual(tmag.acts[0], { verb: 'send', target: 's1', text: 'Now lint it' })

    // Plain message without reply-to refuses to guess.
    await bridge.handleUpdate(
      {
        update_id: 21,
        message: { message_id: 501, chat: { id: OWNER_ID, type: 'private' }, from: { id: OWNER_ID }, text: 'hello?' },
      },
      ctl.signal,
    )
    assert.equal(tmag.acts.length, 1)
    assert.ok(tg.sent[tg.sent.length - 1]?.text.includes('Reply to a session message'))
  })

  it('handles /list, /send, /stop, expired buttons, stale update drain and watch 401 exit', async () => {
    const tmag = new FakeTmag()
    const tg = new FakeTelegram()
    tg.staleUpdates = [{ update_id: 77 }]
    const bridge = makeBridge(tmag, tg)
    const ctl = new AbortController()

    assert.equal(await bridge.drainUpdates(ctl.signal), 78)

    bridge.applyWatchDoc(
      {
        type: 'snapshot',
        seq: 1,
        sessions: [{ id: 'abcd1234-rest', agent: 'codex', state: 'working', cwd: '/tmp/web' }],
      },
      ctl.signal,
    )
    await bridge.handleUpdate(
      {
        update_id: 79,
        message: {
          message_id: 1,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/list@tmag_test_bot',
        },
      },
      ctl.signal,
    )
    assert.ok(tg.sent[0]?.text.includes('abcd1234'))

    await bridge.handleUpdate(
      {
        update_id: 80,
        message: {
          message_id: 2,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/send abcd1234 check diff',
        },
      },
      ctl.signal,
    )
    assert.deepEqual(tmag.acts[0], { verb: 'send', target: 'abcd1234', text: 'check diff' })

    await bridge.handleUpdate(
      {
        update_id: 81,
        message: {
          message_id: 3,
          chat: { id: OWNER_ID, type: 'private' },
          from: { id: OWNER_ID },
          text: '/stop abcd1234',
        },
      },
      ctl.signal,
    )
    assert.deepEqual(tmag.acts[1], { verb: 'interrupt', target: 'abcd1234' })

    // Unknown callback token (pre-restart) clears markup without calling tmag.act.
    await bridge.handleUpdate(
      {
        update_id: 82,
        callback_query: {
          id: 'cb-stale',
          from: { id: OWNER_ID },
          message: { message_id: 999, chat: { id: OWNER_ID, type: 'private' } },
          data: 'a:999',
        },
      },
      ctl.signal,
    )
    assert.equal(tmag.acts.length, 2)
    assert.equal(tg.markupEdits.length, 1)
    assert.ok(tg.callbacks.some((c) => c.id === 'cb-stale' && c.text?.includes('expired')))

    // 401 on /v2/watch fails run() instead of spinning forever.
    tmag.watchImpl = async () => {
      throw new Failure(401, 'unauthorized', 'credential revoked')
    }
    await assert.rejects(() => bridge.run(ctl.signal), /401/)
  })
})
