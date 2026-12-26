import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skip, World, waitFor } from './world.ts'

const reason = skip()

describe('tmag-telegram e2e', { skip: reason || false }, () => {
  const world = new World()
  let bridge: Awaited<ReturnType<World['startBridge']>> | undefined

  before(async () => {
    await world.init()
    // Queue a stale update BEFORE starting the bridge to prove startup drains it.
    world.mockTg.push({
      message: {
        message_id: 1,
        chat: { id: world.ownerId, type: 'private' },
        from: { id: world.ownerId },
        text: '/list',
      },
    })
    bridge = await world.startBridge()
    assert.ok(bridge.stderr().includes('leave this machine for Telegram servers'))
    assert.equal(world.mockTg.sent.length, 0, 'stale pre-startup /list update should be drained')
  })

  after(async () => {
    await world.close()
  })

  it('approves a live permission request via Telegram button and notifies with the turn reply', async () => {
    const sentBefore = world.mockTg.sent.length
    world.person(`tmag send ${world.sessionId} block`)

    await waitFor(
      () => world.mockTg.sent.slice(sentBefore).some((m) => m.text.includes('Permission:')),
      15_000,
      'permission card in Telegram',
    )
    const card = world.mockTg.sent.slice(sentBefore).find((m) => m.text.includes('Permission:'))
    assert.ok(card)
    assert.ok(card.text.includes('Bash'))
    const buttons = card.reply_markup?.inline_keyboard.flat() ?? []
    const allowBtn = buttons.find((b) => b.text === 'Allow')
    const clientBtn = buttons.find((b) => b.text === 'Open in tmag-client')
    assert.ok(allowBtn?.callback_data)
    assert.ok(clientBtn?.url?.startsWith(`https://box.tail1234.ts.net/#/s/${world.sessionId}/r/`))

    const editsBefore = world.mockTg.edits.length
    world.mockTg.push({
      callback_query: {
        id: 'cb-allow',
        from: { id: world.ownerId },
        message: { message_id: card.id, chat: { id: world.ownerId, type: 'private' } },
        data: allowBtn.callback_data,
      },
    })

    await waitFor(() => world.mockTg.edits.length > editsBefore, 15_000, 'card edited after Allow')
    const edit = world.mockTg.edits[editsBefore]
    assert.ok(edit)
    assert.ok(edit.text.includes('Allowed'))
    assert.equal(
      edit.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data),
      false,
    )

    await waitFor(
      () =>
        world.mockTg.sent
          .slice(sentBefore)
          .some((m) => m.text.includes('finished') && m.text.includes('answered: block')),
      15_000,
      'finished alert with reply',
    )
  })

  it('automatically strips Telegram buttons when a request is answered outside Telegram', async () => {
    const sentBefore = world.mockTg.sent.length
    const editsBefore = world.mockTg.edits.length
    world.person(`tmag send ${world.sessionId} block`)

    await waitFor(
      () => world.mockTg.sent.slice(sentBefore).some((m) => m.text.includes('Permission:')),
      15_000,
      'second permission card',
    )
    const reqs = world.openRequests()
    assert.ok(reqs[0])
    world.person(`tmag answer ${world.sessionId} ${reqs[0].id} allow`)

    await waitFor(
      () => world.mockTg.edits.slice(editsBefore).some((e) => e.text.includes('Resolved outside Telegram')),
      15_000,
      'external resolution card edit',
    )
    const edit = world.mockTg.edits.slice(editsBefore).find((e) => e.text.includes('Resolved outside Telegram'))
    assert.ok(edit)
    assert.equal(
      edit.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data),
      false,
    )
    await waitFor(() => world.sessionState() === 'idle', 15_000, 'session idle after external answer')
  })

  it('shows read-only summaries with tmag-client deep links (no Allow/Deny) for questions and plans', async () => {
    for (const [prompt, marker] of [
      ['ask', 'Answer in tmag-client or tmux.'],
      ['plan', 'Review and decide in tmag-client or tmux.'],
    ] as const) {
      const sentBefore = world.mockTg.sent.length
      world.person(`tmag send ${world.sessionId} ${prompt}`)
      await waitFor(
        () => world.mockTg.sent.slice(sentBefore).some((m) => m.text.includes(marker)),
        15_000,
        `${prompt} summary card`,
      )
      const card = world.mockTg.sent.slice(sentBefore).find((m) => m.text.includes(marker))
      assert.ok(card)
      const buttons = card.reply_markup?.inline_keyboard.flat() ?? []
      assert.equal(
        buttons.some((b) => b.callback_data),
        false,
        `${prompt} should have no callback buttons`,
      )
      assert.ok(buttons.some((b) => b.url?.includes(`/s/${world.sessionId}/r/`)))

      // Resolve in tmux/CLI so session returns to idle.
      const req = world.openRequests()[0]
      assert.ok(req)
      world.person(`tmag answer ${world.sessionId} ${req.id} deny`)
      await waitFor(() => world.sessionState() === 'idle', 15_000, `session idle after ${prompt}`)
    }
  })

  it('enforces private single-user allowlist, reply-to prompts, /list, /send and /stop', async () => {
    // Unauthorized user and group chat are ignored completely.
    const sentBefore = world.mockTg.sent.length
    world.mockTg.push({
      message: {
        message_id: 20,
        chat: { id: -100777, type: 'supergroup' },
        from: { id: world.ownerId },
        text: '/list',
      },
    })
    world.mockTg.push({
      message: {
        message_id: 21,
        chat: { id: 999999, type: 'private' },
        from: { id: 999999 },
        text: '/list',
      },
    })
    // Now send an authorized /list right after so we know the first two were already processed.
    world.mockTg.push({
      message: {
        message_id: 22,
        chat: { id: world.ownerId, type: 'private' },
        from: { id: world.ownerId },
        text: '/list',
      },
    })
    await waitFor(
      () => world.mockTg.sent.slice(sentBefore).some((m) => m.reply_to === 22),
      15_000,
      'authorized /list response',
    )
    const afterAuth = world.mockTg.sent.slice(sentBefore)
    assert.equal(
      afterAuth.some((m) => m.reply_to === 20 || m.reply_to === 21),
      false,
    )
    assert.ok(afterAuth.find((m) => m.reply_to === 22)?.text.includes(world.sessionId.slice(0, 8)))

    // Swipe-reply to a finished message sends a follow-up prompt to the real fakeagent.
    const finishedMsg = [...world.mockTg.sent].reverse().find((m) => m.text.includes('finished'))
    assert.ok(finishedMsg)
    const sentBeforeReply = world.mockTg.sent.length
    world.mockTg.push({
      message: {
        message_id: 23,
        chat: { id: world.ownerId, type: 'private' },
        from: { id: world.ownerId },
        text: 'hello-from-telegram',
        reply_to_message: { message_id: finishedMsg.id },
      },
    })
    await waitFor(
      () => world.mockTg.sent.slice(sentBeforeReply).some((m) => m.text.includes('answered: hello-from-telegram')),
      15_000,
      'reply to follow-up prompt',
    )

    // /send sleep starts a long turn; /stop interrupts it.
    const sentBeforeSleep = world.mockTg.sent.length
    world.mockTg.push({
      message: {
        message_id: 24,
        chat: { id: world.ownerId, type: 'private' },
        from: { id: world.ownerId },
        text: `/send ${world.sessionId.slice(0, 8)} sleep working`,
      },
    })
    await waitFor(() => world.sessionState() === 'working', 15_000, 'session working on sleep')
    world.mockTg.push({
      message: {
        message_id: 25,
        chat: { id: world.ownerId, type: 'private' },
        from: { id: world.ownerId },
        text: `/stop ${world.sessionId.slice(0, 8)}`,
      },
    })
    await waitFor(
      () =>
        world.mockTg.sent.slice(sentBeforeSleep).some((m) => m.reply_to === 25 && m.text.includes('Interrupt sent')),
      15_000,
      '/stop confirmation',
    )
    await waitFor(() => world.sessionState() === 'idle', 15_000, 'session idle after /stop')
  })

  it('exits non-zero when its tmag credential is revoked', async () => {
    const running = bridge
    assert.ok(running)
    world.person(`tmag auth revoke ${world.credentialId}`)
    await waitFor(() => running.exitCode() !== null, 15_000, 'bridge exits after token revoke')
    assert.equal(running.exitCode(), 1)
    assert.ok(running.stderr().includes('401'))
  })
})
