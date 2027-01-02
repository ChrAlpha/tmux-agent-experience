import { appendFileSync } from 'node:fs'
import { expect, type Locator, type Page, type Route } from '@playwright/test'
import {
  ago,
  another,
  api,
  back,
  copied,
  copies,
  desktop,
  docs,
  fingered,
  hold,
  idle,
  inbox,
  long,
  open,
  ops,
  paired,
  paragraphs,
  placesAs,
  prompt,
  room,
  row,
  runsAs,
  seen,
  shownAt,
  tap,
  test,
  web,
} from './helpers'
import { addTurn, attach, paneOf, person, said, session, tmux, tmuxOn } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

// What the page says, as assistive technology reads it from its one live
// region, whichever layout shows it, beside the notices of its head.
const spoken = (page: Page) => page.locator('[role="status"][aria-live]')

// The lens a session shows, by its name in the segmented control.
const lens = (page: Page, name: 'Turns' | 'Screen' | 'Changes') => page.getByRole('tab', { name, exact: true })

// The screen of the pane that shows a session.
const screen = (page: Page) => page.getByRole('document', { name: /^Screen of / })

// The bar at a session's foot that decides what it asks, and the blocks in
// its turns that say what it asks.
const bar = (page: Page) => page.getByRole('region', { name: 'Decide what it asks' })
const asks = (page: Page) => page.locator('.doc .ask')

// A section of the turns whose prompts hold text.
const turnOf = (page: Page, text: string) =>
  page.locator('section.turn', { has: page.locator('.p-text', { hasText: text }) })

// What the turns scroll in.
const turns = (page: Page) => page.locator('.turns')

// A page comes in over the one it leaves, which stays a moment, inert, as
// it goes: alone waits until the page of the name given is the only one.
const alone = (page: Page, name: string | RegExp) => expect(page.locator('.p-t')).toHaveText([name])

// unfold shows the rows of idle sessions, which the list folds.
async function unfold(page: Page) {
  const idle = page.getByRole('region', { name: 'Idle' })
  await expect(idle).toBeVisible()
  const fold = idle.getByRole('button', { expanded: false })
  if (await fold.count()) await fold.click()
}

// rest waits for what moves in the page to be still: what opened has grown
// and what leaves has gone, as a person reads it once it has.
const rest = (page: Page) =>
  page.evaluate(async () => {
    for (;;) {
      const moving = document
        .getAnimations()
        .filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))
      if (!moving.length) return
      await Promise.all(moving.map((a) => a.finished.catch(() => undefined)))
      await new Promise((r) => requestAnimationFrame(r))
    }
  })

// ran records, frame by frame from now until what it gives is called, what
// runs on each element a selector matches, and on what each holds unless
// `subtree` is false: every animation and transition that comes to an end,
// by its name and the classes of what it runs on. A loop, which says that
// something is on its way, is none of them.
async function ran(page: Page, selector: string, subtree = true) {
  await page.evaluate(
    ({ selector, subtree }) => {
      const out = new Set<string>()
      const look = () => {
        for (const e of document.querySelectorAll(selector))
          for (const a of e.getAnimations({ subtree })) {
            if (!Number.isFinite(a.effect?.getComputedTiming().endTime)) continue
            const on = (a.effect as KeyframeEffect | null)?.target?.getAttribute('class')
            out.add(`${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty} on ${on}`)
          }
        frame = requestAnimationFrame(look)
      }
      let frame = requestAnimationFrame(look)
      Object.assign(window, {
        ran: () =>
          new Promise<string[]>((done) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                cancelAnimationFrame(frame)
                done([...out])
              }),
            ),
          ),
      })
    },
    { selector, subtree },
  )
  return () => page.evaluate(() => (window as unknown as { ran: () => Promise<string[]> }).ran())
}

/** Whether what scrolls shows its end. */
const atEnd = (page: Page) => turns(page).evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 2)

// scrolled scrolls the turns by some pixels, as a finger does: a phone's
// WebKit has no wheel for a test to turn.
const scrolled = (page: Page, by: number) =>
  turns(page).evaluate((e, by) => {
    e.dispatchEvent(new WheelEvent('wheel'))
    e.scrollTop += by
  }, by)

// readUp scrolls the turns up to their top a little at a time, as a finger
// does, and gives where it got to and the heights the island at their foot
// had on the way.
const readUp = (page: Page) =>
  turns(page).evaluate(async (e) => {
    e.dispatchEvent(new WheelEvent('wheel'))
    const island = document.querySelector('.island')
    const heights = new Set<number>()
    for (let i = 0; i < 600 && e.scrollTop > 0; i++) {
      e.scrollTop -= 80
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      heights.add(Math.round(island?.getBoundingClientRect().height ?? 0))
    }
    return { top: e.scrollTop, heights: [...heights] }
  })

// chevron says where the chevron of a control that shows more sits: how
// far after its words, and how far short of the right edge of the room the
// control gives what it holds.
const chevron = (control: Locator) =>
  control.evaluate((e) => {
    const icon = e.querySelector('svg.i')?.getBoundingClientRect()
    const texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    let words = 0
    for (let t = texts.nextNode(); t; t = texts.nextNode()) {
      if (!t.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(t)
      words = Math.max(words, range.getBoundingClientRect().right)
    }
    const box = e.getBoundingClientRect()
    const room = box.right - Number.parseFloat(getComputedStyle(e).paddingRight)
    return { after: (icon?.left ?? 0) - words, short: room - (icon?.right ?? 0) }
  })

/** Whether a control's chevron is turned, as it is while what it folds shows. */
const turned = (control: Locator) =>
  control.locator('svg.i').evaluate((e) => {
    const s = getComputedStyle(e)
    return s.rotate !== 'none' || s.transform !== 'none'
  })

/** The left edge of an element's box. */
const leftOf = (el: Locator) => el.evaluate((e) => e.getBoundingClientRect().left)

/** How light a colour the browser computed is, from 0 to 1. */
const lightness = (color: string) => {
  const ok = color.match(/^oklch\(([\d.]+)(%?)/)
  if (ok) return Number(ok[1]) / (ok[2] ? 100 : 1)
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number)
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

test('goes back where the person came from, as the browser would', async ({ page }) => {
  await paired(page)
  // A session opened from a link goes up to the sessions in its place.
  await open(page, web)
  await expect(page.locator('.p-t')).toBeVisible()
  const entries = await page.evaluate(() => history.length)
  await back(page)
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible()
  expect(await page.evaluate(() => history.length)).toBe(entries)
  // One opened from the list goes back to it, and forward to it again.
  await unfold(page)
  await tap(page, api)
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await back(page)
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('.p-t')).toBeVisible()
  // What a session opens goes back to it, and it to the inbox, across a reload.
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'New agent here' }).click()
  const sheet = page.getByRole('dialog', { name: 'Start an agent' })
  await expect(sheet).toBeVisible()
  await page.reload()
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await back(page)
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible()
})

test("shows a session's turns, and what agents write as Markdown that stays text", async ({ page }) => {
  await paired(page)
  addTurn(api, {
    id: 'p-md',
    peer: `[tmag] From codex 0b000000, another agent.\n${Array.from({ length: 20 }, (_, i) => `step ${i}`).join('\n')}`,
    reply: [
      '## Build',
      '',
      '1. Build it:',
      '   ```sh',
      '   go build ./...',
      '   ```',
      '2. Check https://example.com/docs?a=1&b=2.',
      '',
      '| Package | Result |',
      '| --- | ---: |',
      '| `internal/serve` | ok |',
      '',
      'Tom &amp; Jerry <img src=x onerror=alert(1)> <script>alert(2)</script> [x](javascript:alert(3))',
    ].join('\n'),
  })
  let dialogs = 0
  page.on('dialog', (d) => {
    dialogs++
    void d.dismiss()
  })
  await open(page, api)
  const reply = page.locator('.reply').last()
  await expect(reply.locator('ol > li figure pre')).toHaveText('go build ./...\n')
  await expect(reply.locator('ol > li figcaption .code-lang')).toHaveText('sh')
  await expect(reply.locator('ol > li')).toHaveCount(2)
  await expect(reply.locator('table td code')).toHaveText('internal/serve')
  // An aligned column keeps its alignment, which no style attribute carries.
  await expect(reply.locator('table td.align-right')).toHaveText('ok')
  await expect(reply.locator('a')).toHaveAttribute('href', 'https://example.com/docs?a=1&b=2')
  await expect(reply).toContainText(
    'Tom & Jerry <img src=x onerror=alert(1)> <script>alert(2)</script> [x](javascript:alert(3))',
  )
  await expect(reply.locator('img, script, a[href^="javascript"]')).toHaveCount(0)
  expect(dialogs).toBe(0)

  // An agent's prompt says which agent sent it, without the line tmag wrote
  // over it, and folds where it is long.
  const peer = page.locator('.p.is-from').last()
  await expect(peer.locator('.p-tag')).toContainText('codex')
  await expect(peer.locator('.p-text')).toHaveText(/^step 0\n/)
  await expect(peer).toHaveClass(/is-folded/)
  // Its words carry a chevron right after them, which turns as all shows.
  const all = peer.getByRole('button', { name: 'Show all' })
  const after = (await chevron(all)).after
  expect(after).toBeGreaterThanOrEqual(2)
  expect(after).toBeLessThanOrEqual(8)
  await all.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  expect(await fingered(all)).toBe(true)
  await all.click()
  await expect(peer).not.toHaveClass(/is-folded/)
  await expect.poll(() => turned(peer.getByRole('button', { name: 'Show less' }))).toBe(true)
})

test('says at the top of the turns that they are its last 20, where a read gave as many', async ({ page }) => {
  await paired(page)
  // The turns a read gives, as many as a test says.
  let many = 20
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.get('turns') === '20',
    async (route) => {
      const res = await route.fetch()
      const turns = Array.from({ length: many }, (_, i) => ({
        id: `p-${i}`,
        prompts: [{ text: `step ${i}` }],
        reply: `done ${i}`,
      }))
      await route.fulfill({ response: res, json: { turns } })
    },
  )
  await open(page, api)
  await expect(page.locator('.doc .turn')).toHaveCount(20)
  const older = page.locator('.doc > .older')
  await expect(older).toHaveText('Its last 20 turns')
  await older.scrollIntoViewIfNeeded()
  const box = await older.boundingBox()
  const first = await page.locator('.doc .turn').first().boundingBox()
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(first?.y ?? 0)
  // It says so as quietly as the line under the session's name.
  const look = (el: Locator) => el.evaluate((e) => getComputedStyle(e).color)
  expect(await look(older)).toBe(await look(page.locator('.p-sub .meta')))
  // Fewer are all there are.
  many = 19
  await page.reload()
  await expect(page.locator('.doc .turn')).toHaveCount(19)
  await expect(older).toHaveCount(0)
})

test("reads a session's turns before its last 20 a page at a time, the person's place kept, down to its first", async ({
  page,
}, info) => {
  const name = info.project.name
  for (let i = 0; i < 25; i++)
    addTurn(api, { id: `p-page-${i}-${name}`, prompt: `Read page ${i} on ${name}`, reply: `Page ${i} read.` })
  // Every turn the transcript holds, as tmag pages back through them.
  const all: string[] = []
  for (let before = ''; ; ) {
    const doc = JSON.parse(person(`tmag read ${api.session} --turns 20 --json${before && ` --before ${before}`}`))
    all.unshift(...doc.turns.map((t: { id: string }) => t.id))
    if (!doc.earlier) break
    before = doc.turns[0].id
  }
  expect(all.length).toBeGreaterThan(20)
  await paired(page)
  await open(page, api)
  const shown = page.locator('.doc > .turn')
  await expect(shown).toHaveCount(20)
  // The way to those before shows where the note that there may be more did.
  await expect(page.locator('.doc > .older')).toHaveCount(0)
  const more = page.getByRole('button', { name: 'Earlier turns', exact: true })
  for (let n = 20; n < all.length; ) {
    await more.scrollIntoViewIfNeeded()
    // The turn first shown stays where the person sees it as those before it come above.
    const first = await shown.first().elementHandle()
    const top = () => first?.evaluate((e) => e.getBoundingClientRect().top) ?? 0
    const was = await top()
    await more.click()
    n = Math.min(all.length, n + 20)
    await expect(shown).toHaveCount(n)
    expect(Math.abs((await top()) - was)).toBeLessThan(1)
    // And it stays there once nothing moves.
    await rest(page)
    expect(Math.abs((await top()) - was)).toBeLessThan(1)
    // Those before the last 20 are a line each.
    await expect(shown.first().locator('.turn-c')).toHaveAttribute('aria-expanded', 'false')
  }
  // At the first turn, there is no way further back.
  await expect(more).toHaveCount(0)
  await expect(page.locator('.doc > .older')).toHaveCount(0)
})

test('shows a prompt it sent until its turns show it, and then only there', async ({ page }) => {
  await paired(page)
  await open(page, docs)
  await expect(page.getByText('Reading its turns…')).toHaveCount(0)
  // With nothing written, there is nothing to send.
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  const sent = page.locator('.p.is-sent')
  const shown = page.locator('.p:not(.is-sent) .p-text', { hasText: /^block$/ })
  const before = await shown.count()
  // The turns read after the send come late, as over a slow network.
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('turns'),
    async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue()
    },
  )
  await prompt(page, 'block')
  try {
    // It says what the session does with it as it was sent, whatever it
    // does since.
    await expect(sent.locator('.p-sub')).toHaveText('· sent, it starts a turn with this')
    await expect(sent.locator('.p-text')).toHaveText('block')
    // Pi's turn waits on its dialog: only its turns showing the prompt take
    // it away.
    await expect(sent).toHaveCount(0)
    expect(session(docs)?.state).not.toBe('idle')
    await expect(shown).toHaveCount(before + 1)
  } finally {
    // The person answers the dialog in the terminal.
    tmux('send-keys', '-t', `main:${docs.name}`, 'yes', 'Enter')
  }
})

test('keeps a prompt it sent in one place as it goes, is sent and shows in its turn', async ({ page }, info) => {
  await paired(page)
  await open(page, api)
  await expect(page.locator('.doc').getByText('Reading its turns…')).toHaveCount(0)
  // The send and the turns read after it come late, as over a slow network,
  // so that each stage shows a while.
  const late = (ms: number) => async (route: Route) => {
    await new Promise((r) => setTimeout(r, ms))
    await route.continue()
  }
  await page.route((url) => url.pathname === '/v2/act', late(400))
  await page.route((url) => url.pathname === '/v2/read' && url.searchParams.has('turns'), late(800))
  // What the prompt shows at each frame, and the element that shows it: a
  // prompt of its own, as the turns hold those sent before. Its place and
  // size are read to a hundredth of a pixel.
  const text = `sleep while it is sent on ${info.project.name} ${info.repeatEachIndex}`
  await page.evaluate((text) => {
    const w = window as unknown as { seen: { el: number; sub: string; sent: boolean; top: number; h: number }[] }
    const els: Element[] = []
    w.seen = []
    const tick = () => {
      const el = [...document.querySelectorAll('.doc .p')].find((p) => p.querySelector('.p-text')?.textContent === text)
      if (el) {
        if (!els.includes(el)) els.push(el)
        const r = el.getBoundingClientRect()
        const band = el.closest('.band')?.getBoundingClientRect()
        w.seen.push({
          el: els.indexOf(el),
          sub: el.querySelector('.p-sub')?.textContent ?? '',
          sent: el.classList.contains('is-sent'),
          top: Math.round((r.top - (band?.top ?? 0)) * 100) / 100,
          h: Math.round(r.height * 100) / 100,
        })
      }
      if (!el || el.classList.contains('is-sent') || w.seen.length < 2) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, text)
  await prompt(page, text)
  try {
    await expect(page.locator('.doc .p:not(.is-sent) .p-text', { hasText: text })).toBeVisible()
    const seen = await page.evaluate(() => (window as unknown as { seen: Record<string, unknown>[] }).seen)
    // One element, whose place and size hold, says how the prompt fares.
    expect(new Set(seen.map((x) => x.el))).toEqual(new Set([0]))
    expect(new Set(seen.map((x) => x.top)).size).toBe(1)
    expect(new Set(seen.map((x) => x.h)).size).toBe(1)
    expect([...new Set(seen.map((x) => x.sub))]).toEqual(['· sending…', '· sent, it starts a turn with this', ''])
    expect(seen.at(-1)?.sent).toBe(false)
  } finally {
    tmux('send-keys', '-t', paneOf(api).id, '/end', 'Enter')
  }
})

test('shows a prompt Claude Code folded as a paste as it was sent, in the turn it runs', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await expect(page.getByText('Reading its turns…')).toHaveCount(0)
  // Pasted into the idle session, a prompt of more than two line breaks is
  // one Claude Code folds, and writes between tags in its transcript.
  const text = 'A report in lines:\n- the first\n- the second\nsleep while it is read'
  await prompt(page, text)
  try {
    await expect(page.locator('.doc .cursor')).toHaveText(/^Working/)
    await expect
      .poll(() => page.locator('section.turn').last().locator('.p-text').first().textContent(), { timeout: 10_000 })
      .toBe(text)
    await expect(page.locator('.p.is-sent')).toHaveCount(0)
    expect(session(api)?.state).toBe('working')
  } finally {
    tmux('send-keys', '-t', paneOf(api).id, '/end', 'Enter')
  }
})

test('reads the turn that ended again until its reply is written', async ({ page }, info) => {
  await paired(page)
  await open(page, docs)
  await expect(page.locator('.doc')).toBeVisible()
  // For half a second after the turn ends, its reply is not written yet, as
  // Claude Code may write it after its Stop hook, and no event follows.
  const text = `a short task on ${info.project.name}`
  let unwritten = 0
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('turns'),
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      const last = doc.turns.at(-1)
      if (last?.reply === `answered: ${text}` && (!unwritten || Date.now() - unwritten < 500)) {
        unwritten ||= Date.now()
        last.reply = ''
      }
      await route.fulfill({ response: res, json: doc })
    },
  )
  await prompt(page, text)
  await expect.poll(() => unwritten).toBeGreaterThan(0)
  await expect(page.locator('.reply').last()).toHaveText(`answered: ${text}`)
})

test('allows a permission from the bar at its foot, and the title counts what waits', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  // The turns say what it asks; the bar, two rows over the foot, decides it.
  const ask = asks(page)
  await expect(ask.locator('.ask-kind')).toHaveText('· Bash')
  await expect(ask.locator('.ask-cmd')).toHaveText('date')
  await expect(bar(page).locator('.db-kind')).toHaveText('Bash')
  await expect(bar(page).locator('.db-detail')).toHaveText('date')
  await rest(page)
  expect((await bar(page).boundingBox())?.height).toBeGreaterThanOrEqual(88)
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0)
  await expect(page).toHaveTitle('(1) tmag')
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect(ask).toHaveCount(0)
  // What it did, in the words a row says it with, and in a line of the turn.
  await expect(spoken(page)).toHaveText('Allowed')
  await expect(page.locator('.doc .decided').last()).toContainText('Allowed')
  await expect(page.locator('.doc .decided b').last()).toHaveText('Bash')
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await expect(page).toHaveTitle('tmag')
  // The box to prompt it comes back in its place.
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
})

test('waits for the request input before allowing, but can deny even when the read fails', async ({ page }) => {
  await paired(page)
  const request = (url: URL) => url.pathname === '/v2/request'
  await page.route(request, (route) =>
    route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Request unavailable' } } }),
  )
  await open(page, api)
  await prompt(page, 'block')
  const retry = asks(page).getByRole('button', { name: 'Read again' })
  await expect(retry).toBeVisible()
  const allow = bar(page).getByRole('button', { name: 'Allow' })
  await expect(bar(page)).not.toHaveClass(/arming/)
  await expect(allow).toBeDisabled()
  await expect(bar(page).getByRole('button', { name: 'Deny', exact: true })).toBeEnabled()
  await page.unroute(request)
  await retry.click()
  await expect(asks(page).locator('.ask-cmd')).toHaveText('date')
  await expect(allow).toBeEnabled()
  await allow.click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('shows additional Bash parameters while Full input is closed', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/request',
    async (route) => {
      const response = await route.fetch()
      const doc = await response.json()
      await route.fulfill({
        response,
        json: { ...doc, input: { ...doc.input, dangerouslyDisableSandbox: true, timeout: 60000 } },
      })
    },
  )
  await open(page, api)
  await prompt(page, 'block')
  const ask = asks(page)
  await expect(ask.locator('.ask-cmd')).toHaveText('date')
  await expect(ask.getByRole('button', { name: 'Full input' })).toHaveAttribute('aria-expanded', 'false')
  const extra = ask.locator('.ask-extras')
  await expect(extra).toBeVisible()
  await expect(extra.locator('dt')).toHaveText(['dangerouslyDisableSandbox', 'timeout'])
  await expect(extra.locator('dd')).toHaveText(['true', '60000'])
  await bar(page).getByRole('button', { name: 'Deny', exact: true }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:deny')
})

test('denies a permission in one tap without asking for a reason', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(bar(page).getByRole('button', { name: 'Deny with note' })).toBeVisible()
  await bar(page).getByRole('button', { name: 'Deny', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Reason' })).toHaveCount(0)
  await expect(asks(page)).toHaveCount(0)
  await expect(spoken(page)).toHaveText('Denied')
  await expect.poll(() => said(api).at(-1)).toBe('hook:deny')
})

test('keeps the note typed in the bar while the watch reports other sessions, and denies with it', async ({ page }) => {
  const [c] = await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  // The optional note takes the keyboard.
  await bar(page).getByRole('button', { name: 'Deny with note' }).click()
  const reason = page.getByRole('textbox', { name: 'Reason' })
  await expect(reason).toBeFocused()
  await expect(reason).toHaveAttribute('placeholder', 'Tell Claude Code why (optional)')
  await page.keyboard.type('half a rea')
  // Another session starts and ends a turn while the person types.
  await page.evaluate(
    async ({ token, target }) => {
      await fetch('/v2/act', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ verb: 'send', target, text: 'meanwhile' }),
      })
    },
    { token: c?.token ?? '', target: web.session },
  )
  await expect.poll(() => said(web).includes('meanwhile')).toBe(true)
  await idle(web)
  await page.keyboard.type('son')
  await expect(reason).toBeFocused()
  await expect(reason).toHaveValue('half a reason')
  await bar(page).getByRole('button', { name: 'Deny', exact: true }).click()
  await expect(asks(page)).toHaveCount(0)
  await expect(spoken(page)).toHaveText('Denied')
  await expect(page.locator('.doc .decided .dec-note').last()).toHaveText('“half a reason”')
  await expect.poll(() => said(api).at(-1)).toBe('hook:deny:half a reason')
})

test('answers a question in the turns, which the bar submits once each has an answer', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'ask')
  const ask = asks(page)
  await expect(ask.locator('legend')).toContainText('Pick a color')
  const submit = bar(page).getByRole('button', { name: 'Submit' })
  await expect(submit).toBeDisabled()
  const blue = ask.getByRole('radio', { name: /^blue/ })
  await blue.click()
  await expect(blue).toHaveAttribute('aria-checked', 'true')
  await submit.click()
  await expect(ask).toHaveCount(0)
  await expect(spoken(page)).toHaveText('Answered: blue')
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow Pick a color=blue')
})

test("gives an option of a question a finger's height, a line of words in its middle", async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'ask')
  const red = asks(page).getByRole('radio', { name: /^red/ })
  // The turns move as the question is read and shows: the target holds once they settle.
  await expect.poll(() => fingered(red)).toBe(true)
  const around = await room(red)
  expect(Math.abs(around.above - around.below)).toBeLessThanOrEqual(1)
  await red.click()
  await bar(page).getByRole('button', { name: 'Submit' }).click()
  await expect(asks(page)).toHaveCount(0)
})

test('keeps what the person picked and wrote of what a session asks as the window changes the layout under it', async ({
  browser,
}) => {
  const { context, page } = await desktop(browser)
  try {
    await open(page, api)
    await prompt(page, 'ask')
    const blue = asks(page).getByRole('radio', { name: /^blue/ })
    await blue.click()
    await expect(blue).toHaveAttribute('aria-checked', 'true')
    await expect(bar(page).getByRole('button', { name: 'Decline', exact: true })).toBeEnabled()
    await bar(page).getByRole('button', { name: 'Decline with note' }).click()
    const reason = page.getByRole('textbox', { name: 'Reason' })
    await reason.fill('not that one')
    // Too short for the list beside it, one page at a time, and back.
    for (const size of [
      { width: 1280, height: 520 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(size)
      await expect(page.locator('html')).toHaveAttribute('data-layout', size.height < 560 ? 'phone' : 'desktop')
      await expect(reason).toHaveValue('not that one')
    }
    await reason.press('Escape')
    await expect(blue).toHaveAttribute('aria-checked', 'true')
    await bar(page).getByRole('button', { name: 'Submit' }).click()
    await expect.poll(() => said(api).at(-1)).toBe('hook:allow Pick a color=blue')
  } finally {
    await context.close()
  }
})

test('names in its address the request the person chose over the one its link named, whatever the layout, and a link chooses its own again', async ({
  browser,
}) => {
  const { context, page } = await desktop(browser)
  try {
    await open(page, api)
    await prompt(page, 'block2')
    await expect(asks(page)).toHaveCount(2)
    const [named, other] = await asks(page).evaluateAll((all) => all.map((e) => e.getAttribute('data-request') ?? ''))
    await page.goto(`/#/s/${api.session}/r/${named}`)
    // The one chosen of those the turns offer.
    const chosen = page.locator('.doc .ask.is-sel')
    await expect(chosen).toHaveAttribute('data-request', named ?? '')
    // The person chooses the other, which the address names in its place,
    // and begins to refuse it.
    await bar(page).getByRole('button', { name: 'Next request' }).click()
    await expect(chosen).toHaveAttribute('data-request', other ?? '')
    await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/r/${other}$`))
    await expect(bar(page)).not.toHaveClass(/arming/)
    await bar(page).getByRole('button', { name: 'Deny with note' }).click()
    const reason = page.getByRole('textbox', { name: 'Reason' })
    await reason.fill('not this one')
    // Too short for the list beside it, one page at a time, and back.
    for (const size of [
      { width: 1280, height: 520 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(size)
      await expect(page.locator('html')).toHaveAttribute('data-layout', size.height < 560 ? 'phone' : 'desktop')
      await expect(chosen).toHaveAttribute('data-request', other ?? '')
      await expect(reason).toHaveValue('not this one')
    }
    // Followed again from elsewhere, the link chooses the request it names.
    await page.goto('/#/')
    await page.goto(`/#/s/${api.session}/r/${named}`)
    await expect(chosen).toHaveAttribute('data-request', named ?? '')
    await expect(reason).toHaveCount(0)
    for (const id of [named, other]) {
      await expect(chosen).toHaveAttribute('data-request', id ?? '')
      await expect(bar(page)).not.toHaveClass(/arming/)
      await bar(page).getByRole('button', { name: 'Allow' }).click()
    }
    await expect(asks(page)).toHaveCount(0)
  } finally {
    await context.close()
  }
})

test('ends the turns in what a session asks, which the person reads up from, the bar holding still', async ({
  page,
}, info) => {
  await paired(page)
  // As many turns as a read gives, the last 20, so that what earlier tests
  // left in the session's transcript is not what the person reads up.
  for (let i = 0; i < 20; i++)
    addTurn(api, {
      id: `p-up-${i}-${info.project.name}`,
      prompt: `Read up ${i} on ${info.project.name}`,
      reply: paragraphs(2, `up ${i}`),
    })
  await open(page, api)
  await prompt(page, 'block')
  // What it asks ends the turns, in view, and the bar decides it alone.
  const ask = asks(page)
  await expect(ask.locator('.ask-cmd')).toHaveText('date')
  await expect(ask).toBeInViewport()
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0)
  await rest(page)
  expect(await atEnd(page)).toBe(true)
  const end = page.getByRole('button', { name: 'Go to the end' })
  await expect(end).toHaveCount(0)
  // Read up a little at a time, the turns reach their top, and nothing at
  // the foot changes on the way.
  const { top, heights } = await readUp(page)
  expect(top).toBe(0)
  expect(heights).toHaveLength(1)
  await expect(page.locator('.doc .older, .doc .turn').first()).toBeInViewport()
  // Away from it, a way back to the end, as the bar's line is.
  await end.click()
  await expect(ask).toBeInViewport()
  await expect(end).toHaveCount(0)
  await turns(page).evaluate((e) => {
    e.dispatchEvent(new WheelEvent('wheel'))
    e.scrollTop = 0
  })
  await bar(page).locator('.db-label').click()
  await expect(ask).toBeInViewport()
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('opens a session at the start of its last turn where that turn is longer than the room, else at the end', async ({
  page,
}, info) => {
  await paired(page)
  const text = `Write it long on ${info.project.name}`
  addTurn(api, { id: `p-long-${info.project.name}`, prompt: text, reply: paragraphs(30, 'long') })
  await open(page, api)
  // Its prompt shows right under the head, where what scrolls starts clear
  // of it, and a way to the end over the foot.
  const last = page.locator('section.turn').last()
  const first = last.locator('.p-text').first()
  await expect(first).toHaveText(text)
  await expect(first).toBeInViewport()
  const under = () =>
    last.locator('.band').evaluate((e) => {
      const scroll = e.closest('.turns') as HTMLElement
      const top = scroll.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(scroll).paddingTop)
      return e.getBoundingClientRect().top - top
    })
  // WebKit scrolls by whole pixels, over a reply whose lines are not.
  await expect.poll(async () => Math.abs(await under())).toBeLessThanOrEqual(1)
  expect(await atEnd(page)).toBe(false)
  const end = page.getByRole('button', { name: 'Go to the end' })
  await expect(end).toBeVisible()
  expect(await fingered(end)).toBe(true)
  await end.click()
  await expect.poll(() => atEnd(page)).toBe(true)
  await expect(end).toHaveCount(0)
  // A short last turn shows at the end, under what came before it.
  addTurn(api, { id: `p-short-${info.project.name}`, prompt: `And short on ${info.project.name}`, reply: 'Done.' })
  await page.reload()
  await expect(page.locator('section.turn').last().locator('.reply')).toHaveText('Done.')
  await expect.poll(() => atEnd(page)).toBe(true)
  await expect(end).toHaveCount(0)
})

test('shows the turns before the last that ended a line each, which opens it whole', async ({ page }, info) => {
  await paired(page)
  const name = info.project.name
  addTurn(api, {
    id: `p-line-1-${name}`,
    prompt: `Which tests flake on ${name}?\nList them.`,
    reply: `\`\`\`sh\ngo test ./...\n\`\`\`\n\nThree flake on ${name}: the watch, the pairing and the reply.`,
  })
  addTurn(api, { id: `p-line-2-${name}`, prompt: `Fix them on ${name}`, reply: `Fixed on ${name}.` })
  await open(page, api)
  await expect(turnOf(page, `Fix them on ${name}`).locator('.reply')).toHaveText(`Fixed on ${name}.`)
  // The one before is a line: its prompt's first line, and its reply's
  // first words that are not code.
  const line = page.locator('button.turn-c', { hasText: `Which tests flake on ${name}?` })
  await expect(line).toHaveAttribute('aria-expanded', 'false')
  await expect(line.locator('.tc-p')).toHaveText(`Which tests flake on ${name}?`)
  await expect(line.locator('.tc-2')).toHaveText(`Three flake on ${name}: the watch, the pairing and the reply.`)
  await line.click()
  const whole = turnOf(page, `Which tests flake on ${name}?`)
  await expect(whole.locator('.reply figure pre')).toHaveText('go test ./...\n')
  await expect(line).toHaveCount(0)
})

test('stays at the end of the turns as a keyboard takes their room, and where the person reads away from it', async ({
  page,
}, info) => {
  await paired(page)
  for (let i = 0; i < 20; i++)
    addTurn(api, {
      id: `p-keys-${i}-${info.project.name}`,
      prompt: `Answer me ${i} on ${info.project.name}`,
      reply: paragraphs(2, `keys ${i}`),
    })
  await open(page, api)
  const reply = page.locator('section.turn').last().locator('.reply')
  await expect(reply).toContainText('keys 19, paragraph 1')
  await expect.poll(() => atEnd(page)).toBe(true)
  // The keyboard opens under the end of the reply the person answers, which
  // stays in view though the turn no longer fits what is left of the room.
  // A browser may lay out a new size a few frames after it is set: each step
  // waits for the room to have it.
  const size = page.viewportSize() ?? { width: 390, height: 844 }
  const box = page.getByRole('textbox', { name: 'Message' })
  const scroll = turns(page)
  const room = () => scroll.evaluate((e) => e.clientHeight)
  const full = await room()
  await box.click()
  await page.setViewportSize({ width: size.width, height: 400 })
  await expect.poll(room).toBeLessThan(full)
  await expect.poll(() => atEnd(page)).toBe(true)
  await page.setViewportSize(size)
  await expect.poll(room).toBe(full)
  await expect.poll(() => atEnd(page)).toBe(true)
  // Read up from it, the keyboard leaves the turns where they are.
  const up = await scroll.evaluate((e) => {
    e.dispatchEvent(new WheelEvent('wheel'))
    e.scrollTop -= 200
    return e.scrollTop
  })
  await box.click()
  await page.setViewportSize({ width: size.width, height: 400 })
  await expect.poll(room).toBeLessThan(full)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await scroll.evaluate((e) => e.scrollTop)).toBe(up)
  await page.setViewportSize(size)
})

test('reviews a request in place over Screen and Changes on a phone', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(asks(page)).toHaveCount(1)
  await lens(page, 'Screen').click()
  const strip = page.locator('.strip')
  await expect(strip.locator('.db-kind')).toHaveText('Bash')
  await expect(bar(page)).toHaveCount(0)
  await strip.getByRole('button', { name: 'Review request' }).click()
  const command = bar(page).locator('.ask .ask-cmd')
  await expect(command).toHaveText('date')
  await expect(command).toBeInViewport()
  await expect(lens(page, 'Screen')).toHaveAttribute('aria-selected', 'true')
  // Covered by the panel, the screen's key bar stays inert and ignores /.
  await page.keyboard.press('/')
  await expect(page.locator('.p-inkbar')).toHaveAttribute('inert', '')
  await expect(page.locator('.p-inkbar .kl-in')).not.toBeFocused()
  await bar(page).getByRole('button', { name: 'Collapse request' }).click()
  await expect(bar(page)).toHaveCount(0)
  await lens(page, 'Changes').click()
  await expect(bar(page)).toHaveClass(/is-collapsed/)
  await expect(bar(page).locator('.db-kind')).toHaveText('Bash')
  await bar(page).getByRole('button', { name: 'Review request' }).click()
  await expect(command).toHaveText('date')
  await expect(command).toBeInViewport()
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await expect(lens(page, 'Changes')).toHaveAttribute('aria-selected', 'true')
  // Answered here, it is not a request the link names that is no longer open.
  await expect(page.getByText('The request this link names is no longer open.')).toHaveCount(0)
})

test('stops a turn, and shows the screen of its pane', async ({ page }) => {
  await paired(page)
  await open(page, api)
  // A turn that runs until it is stopped, whatever the time a step takes.
  await prompt(page, 'sleep on a long task')
  await expect(page.locator('.doc .cursor')).toHaveText(/^Working \d+s$/)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(() => said(api).at(-1)).toBe('interrupted')
  const stopped = page.locator('section.turn').last()
  await expect(stopped.locator('.marker')).toHaveText('Stopped')
  await expect(page.locator('.doc .cursor')).toHaveCount(0)
  // With no reply, what it wrote on its way is all it said, and stays.
  await expect(stopped.locator('.worked')).toHaveAttribute('aria-expanded', 'true')
  await expect(stopped.locator('.way-text')).toHaveText(['on a long task'])

  await lens(page, 'Screen').click()
  await expect(screen(page)).toContainText('ready')
  await lens(page, 'Turns').click()
  await expect(page.locator('.doc')).toBeVisible()
})

test('says what a working agent works on, as its title says', async ({ page }) => {
  await paired(page, '', 'two')
  await page.goto(`/#/two/s/${ops.session}`)
  await prompt(page, 'sleep while the parser is rewritten')
  // The agent titles its pane after the prompt, which no event reports:
  // the page reads it with the screen, past its glyph.
  const pane = paneOf(ops)
  const titled = () => tmuxOn('two', 'display-message', '-p', '-t', pane.id, '#{pane_title}').trim()
  await expect.poll(titled).toMatch(/^✳ (?!Claude Code$)/)
  // The session is named for it while it works.
  await expect(page.locator('.p-t')).toHaveText(titled().replace(/^✳ /, ''))
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.locator('.doc .cursor')).toHaveCount(0)
})

test('says at the end of its turn that an agent works, and the one thing that says why it writes nothing', async ({
  page,
}) => {
  // What tmag reads of api: its shell runs a call for two minutes; then
  // none, and tmag has heard nothing from it for seven minutes and a half.
  let calls: (at: number) => unknown[] = (at) => [{ tool: 'Bash', since: ago(at, 2 * 60_000) }]
  await runsAs(page, (s, at) => (s.id === api.session ? { ...s, calls: calls(at) } : s), 7.5 * 60_000)
  await paired(page)
  await open(page, api)
  await prompt(page, 'sleep while its line is read')
  const line = page.locator('.doc .cursor')
  await expect(line).toHaveText(/^Working \d+m · Bash for 9m$/, { timeout: 20_000 })
  // It says so once: the head leaves it to the turns while they show.
  const head = page.locator('.p-sub')
  await expect(head).not.toContainText('working')
  // Nothing of its screen, whose rows are its own box to prompt.
  await expect(page.locator('.doc').getByRole('document')).toHaveCount(0)
  expect(await line.locator('.caret').evaluate((e) => getComputedStyle(e).animationName)).toBe('caret')
  calls = () => []
  // A guess, said as one: its cursor stands hollow and still.
  await expect(line).toHaveText(/^Working \d+m · no word for 7m; it may be asking something on its screen$/, {
    timeout: 20_000,
  })
  expect(await line.locator('.caret').evaluate((e) => getComputedStyle(e).animationName)).toBe('none')
  await line.getByRole('button', { name: 'on its screen' }).click()
  await expect(lens(page, 'Screen')).toHaveAttribute('aria-selected', 'true')
  await expect(screen(page)).toBeVisible()
  await expect(head).toContainText('working')
  await lens(page, 'Turns').click()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(line).toHaveCount(0)
})

test('sends with Send and never stops with the second of two presses on it, where Stop comes', async ({ page }) => {
  const id = '1e000000-0000-7000-8000-00000000001e'
  const agent = await another('steered', id, { FAKE_INBOX: '1' })
  try {
    await paired(page)
    await page.goto(`/#/s/${id}`)
    await prompt(page, 'sleep reading the parser')
    const stop = page.getByRole('button', { name: 'Stop', exact: true })
    const send = page.getByRole('button', { name: 'Send', exact: true })
    await expect(page.locator('.doc .way-text')).toHaveText(['reading the parser'], { timeout: 20_000 })
    // While a turn runs, Stop stands alone until there is something to send.
    await expect(stop).toBeVisible()
    await expect(send).toHaveCount(0)
    await page.getByRole('textbox', { name: 'Message' }).fill('and its docs')
    await expect(stop).toBeVisible()
    const at = await send.boundingBox()
    if (!at) throw new Error('no Send')
    const press = () => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await press()
    await press()
    // What was sent stands where it was given, as the person's own, and the
    // turn goes on under it.
    const given = page.locator('.doc .way > .p')
    await expect(given).toHaveText(/^You· mid-turnand its docs$/, { timeout: 20_000 })
    expect(await agent.state()).toBe('working')
    tmux('send-keys', '-t', 'main:steered', '/say reading the docs', 'Enter')
    await page.reload()
    const parts = page.locator('.doc .way > *')
    await expect(parts).toHaveText([/^reading the parser\s*$/, /and its docs$/, /^reading the docs\s*$/])
    tmux('send-keys', '-t', 'main:steered', '/end', 'Enter')
    // Once the turn ended, its prompts stand over how long it worked, which
    // is where what it wrote on its way went, and its reply.
    const ended = page.locator('section.turn').last()
    await expect(ended.locator('.reply')).toHaveText('answered: sleep reading the parser')
    await expect(ended.locator('.band .p-text')).toHaveText(['sleep reading the parser', 'and its docs'])
    await expect(ended.locator('.way')).toHaveCount(0)
  } finally {
    agent.stop()
  }
})

test('keeps the line of the turn that runs as its turns catch up with it, the keyboard on its Stop included', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await expect(page.locator('.doc').getByText('Reading its turns…')).toHaveCount(0)
  // The turns read lag the turn the session runs until they are let go.
  const { held, go } = hold()
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('turns'),
    async (route) => {
      await held
      await route.continue()
    },
  )
  await prompt(page, 'sleep while its turns lag')
  const sent = page.locator('.doc .p.is-sent')
  await expect(sent).toHaveText(/sleep while its turns lag/)
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  await stop.focus()
  go()
  await expect(sent).toHaveCount(0)
  await expect(page.locator('.doc .p').last()).toHaveText(/sleep while its turns lag/)
  await expect(stop).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => said(api).at(-1)).toBe('interrupted')
})

test('writes a running turn as its agent does, following its end, and folds it over the reply once it ends', async ({
  page,
}, info) => {
  // An agent that writes on its way calls a tool, whose hook tmag hears;
  // the fake agent runs none, so tmag says it heard from it at each read of
  // what sessions run.
  await runsAs(page, (s, at) => (s.id === api.session ? { ...s, last_hook_at: new Date(at).toISOString() } : s))
  // More than the room holds, so that what scrolls can follow.
  const name = info.project.name
  addTurn(api, { id: `p-room-${name}`, prompt: `Fill the room on ${name}`, reply: paragraphs(12, name) })
  await paired(page)
  await open(page, api)
  await expect(page.locator('.doc').getByText('Reading its turns…')).toHaveCount(0)
  await prompt(page, 'sleep reading the parser')
  const pane = paneOf(api).id
  const end = () => turns(page).evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight)
  try {
    const wrote = page.locator('section.turn').last().locator('.way-text')
    await expect(wrote).toHaveText(['reading the parser'], { timeout: 20_000 })
    const writing = await ran(page, '.turns')
    tmux('send-keys', '-t', pane, '/say running **the tests**', 'Enter')
    // What it writes comes in under what it wrote, simply there, in the
    // reply's type, the last of it in full ink.
    await expect(wrote).toHaveText(['reading the parser', 'running the tests'], { timeout: 20_000 })
    await expect(wrote.locator('strong')).toHaveText('the tests')
    expect(await writing()).toEqual([])
    const ink = (at: Locator) => at.evaluate((e) => getComputedStyle(e).color)
    expect(await ink(wrote.first())).not.toBe(await ink(wrote.last()))
    expect(await turns(page).evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true)
    expect(await end()).toBeLessThan(2)
    await expect(page.locator('.doc .cursor')).toBeInViewport()
    // The person who read up and comes back to the end follows it again.
    await scrolled(page, -300)
    await expect.poll(end).toBeGreaterThan(100)
    await scrolled(page, 600)
    await expect.poll(end).toBeLessThan(2)
    tmux('send-keys', '-t', pane, `/say ${Array.from({ length: 60 }, (_, i) => `file ${i}`).join(' ')}`, 'Enter')
    await expect(wrote).toHaveCount(3, { timeout: 20_000 })
    expect(await end()).toBeLessThan(2)
    await expect(page.locator('.doc .cursor')).toBeInViewport()
    tmux('send-keys', '-t', pane, '/end', 'Enter')
    await idle(api)
    // Once it ended its reply takes that place, under how long it worked,
    // which opens what it wrote on its way.
    const ended = turnOf(page, 'sleep reading the parser')
    const worked = ended.locator('button.worked')
    await expect(worked).toHaveText(/^Worked \d+s$/)
    await expect(worked).toHaveAttribute('aria-expanded', 'false')
    await expect(wrote).toHaveCount(0)
    await expect(page.locator('.doc .cursor')).toHaveCount(0)
    await worked.click()
    await expect(worked).toHaveAttribute('aria-expanded', 'true')
    await expect(ended.locator('.way-text')).toHaveText(['reading the parser', 'running the tests', /^file 0 file 1 /])
  } finally {
    if (session(api)?.state === 'working') tmux('send-keys', '-t', pane, '/end', 'Enter')
  }
})

test('shows all of an update longer than a read of the turns gives as the person asks, while its turn runs and after', async ({
  page,
}, info) => {
  // More than the 2 KiB of each update a read of the turns gives, its end last.
  const steps = Array.from({ length: 100 }, (_, i) => `step ${i} of the long way`).join(', ')
  const long = `On ${info.project.name}: ${steps}, and the end of it.`
  await paired(page)
  await open(page, api)
  await expect(page.locator('.doc').getByText('Reading its turns…')).toHaveCount(0)
  await prompt(page, `sleep ${long}`)
  const pane = paneOf(api).id
  try {
    const read = () => JSON.parse(person(`tmag read ${api.session} --turns 1 --json`)).turns[0]
    await expect.poll(() => read()?.updates?.[0]?.text.slice(0, 20)).toBe(long.slice(0, 20))
    tmux('send-keys', '-t', pane, '/say a short one', 'Enter')
    await expect.poll(() => read()?.updates?.length).toBe(2)
    expect(read().updates[0].cut).toBe(true)
    // The turns show what tmag reads as they show.
    await page.reload()
    const wrote = page.locator('section.turn').last().locator('.way-text')
    await expect(wrote).toHaveText([/^On .*…\s*$/, 'a short one'])
    // Only what is cut has more to show.
    const all = page.locator('section.turn').last().locator('.way').getByRole('button', { name: 'Show all' })
    await all.click()
    await expect(wrote).toHaveText([long, 'a short one'])
    await expect(all).toHaveCount(0)
    tmux('send-keys', '-t', pane, '/end', 'Enter')
    await idle(api)
    // Once it ended, it opens whole.
    const ended = turnOf(page, long.slice(0, 40))
    await ended.locator('button.worked').click()
    await expect(ended.locator('.way-text')).toHaveText([long, 'a short one'])
  } finally {
    if (session(api)?.state === 'working') tmux('send-keys', '-t', pane, '/end', 'Enter')
  }
})

test('folds the first of what a long turn wrote, and keeps what shows in place as they come back', async ({
  page,
}, info) => {
  // More than the room holds, so that what scrolls can keep what shows in place.
  const name = info.project.name
  addTurn(api, { id: `p-above-${name}`, prompt: `Fill what is above on ${name}`, reply: paragraphs(12, name) })
  await paired(page)
  await open(page, api)
  await expect(page.locator('.doc').getByText('Reading its turns…')).toHaveCount(0)
  await prompt(page, `sleep step 0 on ${name}`)
  const pane = paneOf(api).id
  try {
    // More than a read of the turns gives, 20.
    const all = Array.from({ length: 24 }, (_, i) => `step ${i} on ${name}`)
    const last = () => JSON.parse(person(`tmag read ${api.session} --turns 1 --json`)).turns[0]?.updates?.at(-1)?.text
    await expect.poll(last).toBe(all[0])
    for (const step of all.slice(1)) tmux('send-keys', '-t', pane, `/say ${step}`, 'Enter')
    await expect.poll(last).toBe(all.at(-1))
    await page.reload()
    const wrote = page.locator('section.turn').last().locator('.way-text')
    await expect(wrote).toHaveText(all.slice(-8))
    const kept = wrote.filter({ hasText: all[20] as string })
    const top = () => kept.evaluate((e) => e.getBoundingClientRect().top)
    const was = await top()
    await page.locator('.doc .way').getByRole('button', { name: '16 earlier' }).click()
    await expect(wrote).toHaveText(all)
    expect(Math.abs((await top()) - was)).toBeLessThan(1)
    // The turn ends under the person, who reads on where they were, though
    // what it was given meanwhile goes over what it wrote.
    await scrolled(page, -200)
    const read = wrote.filter({ hasText: all[10] as string })
    await expect(read).toBeInViewport()
    const at = () => read.evaluate((e) => e.getBoundingClientRect().top)
    const reading = await at()
    tmux('send-keys', '-t', pane, '/end', 'Enter')
    await idle(api)
    await expect(page.locator('.doc .reply').last()).toHaveText(`answered: sleep ${all[0]}`)
    await expect(page.locator('.doc .cursor')).toHaveCount(0)
    await expect(wrote).toHaveText(all)
    expect(Math.abs((await at()) - reading)).toBeLessThan(1)
  } finally {
    if (session(api)?.state === 'working') tmux('send-keys', '-t', pane, '/end', 'Enter')
  }
})

test('leaves a turn as it was written to the person who reads it as it ends, and folds it for one who follows', async ({
  page,
}) => {
  const id = '1f000000-0000-7000-8000-00000000001f'
  const agent = await another('read', id, { FAKE_INBOX: '1' })
  try {
    await paired(page)
    // The reply comes a while after the turn ended.
    let held = true
    await page.route(
      (url) => url.pathname === '/v2/read' && url.searchParams.has('turns'),
      async (route) => {
        const res = await route.fetch()
        const doc = await res.json()
        const last = doc.turns?.at(-1)
        if (last && held) last.reply = ''
        await route.fulfill({ response: res, json: doc })
      },
    )
    await page.goto(`/#/s/${id}`)
    const last = page.locator('section.turn').last()
    await prompt(page, 'sleep reading the parser')
    await expect(page.locator('.doc .way-text')).toHaveText(['reading the parser'], { timeout: 20_000 })
    await prompt(page, Array.from({ length: 60 }, (_, i) => `line ${i} of what else to read`).join('\n'))
    const given = page.locator('.doc .p', { hasText: 'line 0 of what else' })
    await expect(given.locator('.p-sub')).toHaveText('· mid-turn', { timeout: 20_000 })
    await given.getByRole('button', { name: 'Show all' }).click()
    await scrolled(page, 700)
    const top = () => given.evaluate((e) => e.getBoundingClientRect().top)
    await expect.poll(top).toBeLessThan(0)
    const was = await top()
    tmux('send-keys', '-t', 'main:read', '/end', 'Enter')
    await expect(last.locator('.marker')).toHaveText('No reply', { timeout: 20_000 })
    const stays = async () => {
      await expect(given.getByRole('button', { name: 'Show less' })).toHaveCount(1)
      expect(Math.abs((await top()) - was)).toBeLessThan(1)
    }
    await stays()
    held = false
    await expect(last.locator('.reply')).toHaveText('answered: sleep reading the parser', { timeout: 20_000 })
    await stays()
    // Folded, it leaves what the turn was given over how long it worked.
    const worked = page.locator('.doc button.worked')
    await worked.click()
    await expect(worked).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.doc .band .p')).toHaveCount(2)
    await expect(page.locator('.doc .way')).toHaveCount(0)
    // One who follows has the reply in its place.
    held = true
    await prompt(page, 'sleep reading the docs')
    await expect(last.locator('.way-text')).toHaveText(['reading the docs'], { timeout: 20_000 })
    tmux('send-keys', '-t', 'main:read', '/end', 'Enter')
    await expect(last.locator('.marker')).toHaveText('No reply', { timeout: 20_000 })
    held = false
    await expect(last.locator('.reply')).toHaveText('answered: sleep reading the docs', { timeout: 20_000 })
    await expect(page.locator('.doc .way')).toHaveCount(0)
  } finally {
    agent.stop()
  }
})

test('shows a turn that ended while background tasks run on as ended, its reply and all, and as seen once they end', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await expect(page.locator('.doc').getByText('Reading its turns…')).toHaveCount(0)
  const text = 'background reading the parser'
  await prompt(page, text)
  const pane = paneOf(api).id
  const background = () => {
    const s = session(api)
    return s?.state === 'working' && s.kind === 'background'
  }
  try {
    await expect.poll(background).toBe(true)
    // Its turn ended with its reply, and says how it went.
    const turn = turnOf(page, text).last()
    await expect(turn.locator('.reply')).toHaveText(`answered: ${text}`)
    await expect(turn.locator('.worked')).toHaveText(/^Worked \d+s$/)
    await expect(turn.locator('.way')).toHaveCount(0)
    // What runs on is the session's, after its turns, with no turn to stop.
    await expect(page.locator('.doc .cursor')).toHaveText(/^Working \d+s · in the background$/)
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Reply to Claude Code…')
    // Its prompt is idle: End puts the quit command in the line.
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'End Claude Code', exact: true })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await page.keyboard.press('Escape')
    // Its row names it by the turn it read, and says nothing that turn wrote on its way.
    await back(page)
    await unfold(page)
    await expect(row(page, api).locator('.row-title')).toHaveText(text)
    await expect(row(page, api).locator('.row-word')).toHaveCount(0)
    // The person saw the turn it ended: once the background tasks end, it
    // does not wait on them.
    tmux('send-keys', '-t', pane, '/done', 'Enter')
    await idle(api)
    await expect(row(page, api)).toHaveAttribute('data-glyph', 'idle')
  } finally {
    if (background()) tmux('send-keys', '-t', pane, '/done', 'Enter')
  }
})

test('says in its own words why tmag refused a prompt, and keeps the prompt', async ({ page }) => {
  await paired(page)
  await open(page, web)
  // A turn that runs until it is ended, whatever the time a step takes.
  await prompt(page, 'sleep on a long task')
  await expect.poll(() => session(web)?.state).toBe('working')
  // Codex in a terminal takes a prompt only while it is idle.
  await prompt(page, 'meanwhile')
  await expect(spoken(page)).toHaveText(
    'Not sent: Codex in a terminal takes no prompt while it works. Send it once it is idle.',
  )
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('meanwhile')
  tmux('send-keys', '-t', paneOf(web).id, '/end', 'Enter')
})

test('shows a session in tmux from the head of a wide screen, or with g, where a terminal is attached, and on no phone', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  const show = page.getByRole('button', { name: 'Show in tmux' })
  await expect(page.locator('.doc')).toBeVisible()
  await expect(show).toHaveCount(0)
  await page.keyboard.press('g')
  await expect(spoken(page)).toHaveText('')
  await page.setViewportSize({ width: 1280, height: 800 })
  // Its head shows it in tmux, which its menu then leaves out.
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Show in tmux' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  // No terminal is attached to the computer's tmux: nothing shows it.
  await show.click()
  await expect(spoken(page)).toHaveText('Not shown: no terminal is attached to tmux there, or its pane closed.')
  const detach = attach()
  try {
    await expect.poll(() => tmux('list-clients', '-F', '#{client_name}').trim()).not.toBe('')
    await show.click()
    await expect(spoken(page)).toHaveText('Shown in tmux')
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(api).id)
    // g shows the one the page shows.
    tmux('select-window', '-t', `main:${web.name}`)
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(web).id)
    await page.keyboard.press('g')
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(api).id)
  } finally {
    detach()
  }
})

test("shows a pane in tmux from its head, as a session's", async ({ page }) => {
  await paired(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  const detach = attach()
  try {
    await expect.poll(() => tmux('list-clients', '-F', '#{client_name}').trim()).not.toBe('')
    tmux('select-window', '-t', `main:${web.name}`)
    await page.goto(`/#/p/${encodeURIComponent(paneOf(api).id)}`)
    await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Show in tmux' }).click()
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(api).id)
  } finally {
    detach()
  }
})

test("puts the ways to copy a reply and to show all of it on the reply's keyline, as the boxes in it", async ({
  browser,
}, info) => {
  const { context, page } = await desktop(browser)
  addTurn(api, {
    id: `p-foot-${info.project.name}`,
    prompt: 'Show the command.',
    reply: 'Run this:\n\n```sh\ngo test ./internal/...\n```\n\nThen push.',
  })
  await open(page, api)
  const reply = page.locator('.reply').last()
  const copy = page.getByRole('button', { name: 'Copy the reply' }).last()
  await expect(copy).toBeVisible()
  const block = reply.locator('figure.code')
  const text = reply.locator('p').first()
  await expect.poll(async () => Math.abs((await leftOf(copy)) - (await leftOf(block)))).toBeLessThan(0.5)
  expect(Math.abs((await leftOf(copy)) - (await leftOf(text)))).toBeLessThan(0.5)
  await context.close()
})

test('goes on to what waits with n, between what a session shows with 1, 2 and 3, and to its message box with /', async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  // With nothing waiting, n goes nowhere.
  await page.keyboard.press('n')
  await expect(page).toHaveURL(inbox)
  person(`tmag send ${api.session} 'ended unseen'`)
  await expect(page).toHaveTitle('(1) tmag', { timeout: 15_000 })
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('.reply').last()).toHaveText('answered: ended unseen')
  // Seen as it shows, it waits no more, and nothing else does.
  await expect(page).toHaveTitle('tmag')
  await expect(page.locator('.p-q')).toHaveCount(0)
  await page.keyboard.press('2')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/screen$`))
  await expect(lens(page, 'Screen')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('3')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/changes$`))
  await page.keyboard.press('1')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('.doc')).toBeVisible()
  // / goes to the message box, where every key is the person's, and Escape
  // leaves it.
  const box = page.getByRole('textbox', { name: 'Message' })
  await page.keyboard.press('/')
  await expect(box).toBeFocused()
  await page.keyboard.type('n2/')
  await expect(box).toHaveValue('n2/')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await box.fill('')
  await page.keyboard.press('Escape')
  await expect(box).not.toBeFocused()
  // While a menu is open, its keys are its own.
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.keyboard.press('2')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await page.keyboard.press('Escape')
  // From a session, n goes on to what waits, which the head counts while
  // the person reviews, and nowhere once nothing else waits.
  person(`tmag send ${docs.session} 'ended unseen too'`)
  await expect(page.locator('.p-q')).toHaveText('1 more', { timeout: 15_000 })
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${docs.session}$`))
  await expect(page.locator('.p-q')).toHaveCount(0)
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${docs.session}$`))
})

test('reviews what waits one session after another: a decision brings the next up, and Next goes back after the last', async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  await expect(page).toHaveTitle('tmag')
  // One session asks, and another ends a turn the person has not seen.
  person(`tmag send ${api.session} block`)
  await expect.poll(() => session(api)?.state).toBe('blocked')
  person(`tmag send ${docs.session} 'ended unseen for review'`)
  await expect(page).toHaveTitle('(2) tmag', { timeout: 15_000 })
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('.p-q')).toHaveText('1 more')
  // Once what it asks is decided, the next that waits comes up in its place.
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await expect(page).toHaveURL(new RegExp(`#/s/${docs.session}$`))
  const entries = await page.evaluate(() => history.length)
  // It rises over the one decided, which then leaves.
  await alone(page, 'ended unseen for review')
  await expect(page.locator('.reply').last()).toHaveText('answered: ended unseen for review')
  // A turn it ends while the person reads on waits on them again. (The
  // turn decided ends at once, before or after the page moves on.)
  await idle(api)
  const decided = session(api)?.turn
  person(`tmag send ${api.session} 'ended while reading on'`)
  await expect.poll(() => session(api)?.turn, { timeout: 15_000 }).not.toBe(decided)
  await idle(api)
  await expect(page.locator('.p-q')).toHaveText('1 more')
  // With nothing written, the composer goes on; after the last, back to the list.
  const next = page.getByRole('button', { name: 'Next', exact: true })
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Message' }).fill('a word')
  await expect(next).toHaveCount(0)
  await page.getByRole('textbox', { name: 'Message' }).fill('')
  await next.click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await alone(page, 'ended while reading on')
  await expect(page.locator('.p-q')).toHaveCount(0)
  // A turn the person starts as they pass leaves the way on beside its Stop.
  await prompt(page, 'sleep as the person goes on')
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await expect(next).toBeVisible()
  tmux('send-keys', '-t', paneOf(api).id, '/end', 'Enter')
  await idle(api)
  await next.click()
  await expect(page).toHaveURL(inbox)
  expect(await page.evaluate(() => history.length)).toBe(entries)
})

test('opens the request a link names, and says when it is no longer open', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(asks(page)).toHaveCount(1)
  const request = session(api)?.requests[0]?.id ?? ''
  // Over what the directory changed, the bar says what it asks; the link
  // that names it shows it at the end of the turns, in view.
  await lens(page, 'Changes').click()
  await expect(bar(page).locator('.db-kind')).toHaveText('Bash')
  await page.goto(`/#/s/${api.session}/r/${request}`)
  await expect(lens(page, 'Turns')).toHaveAttribute('aria-selected', 'true')
  const selected = page.locator('.doc .ask.is-sel')
  await expect(selected.locator('.ask-cmd')).toHaveText('date')
  await expect(selected).toBeInViewport()
  await page.goto(`/#/s/${api.session}/r/answered-before`)
  const gone = page.locator('.doc .asks .doc-note')
  await expect(gone).toHaveText('The request this link names is no longer open.')
  await expect(gone).toBeInViewport()
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('goes from a session to the sessions it is tied to, from its menu, and back', async ({ page }) => {
  await paired(page)
  await open(page, web)
  tmux('send-keys', '-t', `main:${api.name}`, `tmag send ${web.session} --reply review the parser`, 'Enter')
  const more = page.getByRole('button', { name: 'More', exact: true })
  await more.click()
  // Each names the other session as its own head does.
  const owes = page.getByRole('menuitem', { name: /^owes a reply to tmag send / })
  await expect(owes).toBeVisible({ timeout: 15_000 })
  // However long that name, the menu keeps to the screen, and says how
  // they tie whole before the name it cuts.
  await expect
    .poll(() =>
      page.getByRole('menu', { name: 'More' }).evaluate((m) => {
        const box = m.getBoundingClientRect()
        const items = [...m.querySelectorAll('[role=menuitem]')].map((i) => i.getBoundingClientRect())
        const tie = m.querySelector('.sh-tie') as HTMLElement
        const words = document.createRange()
        words.selectNodeContents(tie.firstChild as Node)
        return (
          box.left >= 0 &&
          box.right <= innerWidth &&
          items.every((r) => r.left >= box.left && r.right <= box.right + 0.5) &&
          tie.scrollWidth > tie.clientWidth &&
          words.getBoundingClientRect().right <= tie.getBoundingClientRect().right
        )
      }),
    )
    .toBe(true)
  await owes.click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await alone(page, /^tmag send /)
  await more.click()
  await expect(page.getByRole('menuitem', { name: 'asked review the parser' })).toBeVisible()
  await page.keyboard.press('Escape')
  // Back goes to the session it came from.
  await back(page)
  await expect(page).toHaveURL(new RegExp(`#/s/${web.session}$`))
  await alone(page, 'review the parser')
  await idle(web)
  tmux('send-keys', '-t', `main:${web.name}`, `tmag reply ${api.session} done`, 'Enter')
  await more.click()
  await expect(owes).toHaveCount(0, { timeout: 15_000 })
  await page.keyboard.press('Escape')
})

test('says which agent sent a Codex session a prompt, as the line tmag wrote over it does', async ({ page }) => {
  await paired(page)
  tmux('send-keys', '-t', `main:${api.name}`, `tmag send ${web.session} review the parser`, 'Enter')
  await idle(api)
  await idle(web)
  await open(page, web)
  // Codex's transcript names no sender: the line tmag wrote says, and goes.
  const peer = page.locator('.p.is-from').last()
  await expect(peer.locator('.p-tag')).toContainText('claude', { timeout: 15_000 })
  await expect(peer.locator('.p-tag')).not.toContainText('You')
  await expect(peer.locator('.p-text')).toHaveText('review the parser')
  // Named as its row is, however long, it keeps to the eyebrow's one line,
  // cut before its agent's tag.
  await expect
    .poll(() =>
      peer.locator('.p-tag').evaluate((e) => {
        const who = e.querySelector('.p-who') as HTMLElement
        return (
          who.scrollWidth > who.clientWidth &&
          e.scrollWidth <= e.clientWidth &&
          e.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(e).lineHeight) + 0.5
        )
      }),
    )
    .toBe(true)
  // Folded into a line under a later turn, it leaves what it asked the
  // rest of the line.
  const asked = session(web)?.turn
  tmux('send-keys', '-t', `main:${web.name}`, 'thanks', 'Enter')
  await expect.poll(() => session(web)?.turn, { timeout: 15_000 }).not.toBe(asked)
  await idle(web)
  await page.goto('/')
  await open(page, web)
  const line = page.locator('.turn-c').filter({ hasText: 'review the parser' }).last()
  await expect(line.locator('.tc-p')).toHaveText('review the parser')
  expect(
    await line.locator('.tc-1').evaluate((e) => {
      const name = (e.querySelector('.tc-tag') as HTMLElement).getBoundingClientRect().width
      const asked = (e.querySelector('.tc-p') as HTMLElement).getBoundingClientRect().width
      return e.scrollWidth <= e.clientWidth && name <= e.clientWidth / 2 + 0.5 && asked > 0
    }),
  ).toBe(true)
})

test('decides each of what a session asks at once, one after another from the bar', async ({ page }) => {
  await paired(page)
  await open(page, api)
  const allowed = () => said(api).filter((line) => line === 'hook:allow').length
  const before = allowed()
  // Two reads at once, as parallel calls ask.
  await prompt(page, 'block2')
  await expect(asks(page)).toHaveCount(2)
  const pager = bar(page).locator('.pager')
  await expect(pager.locator('.num')).toHaveText('1/2')
  const first = await page.locator('.doc .ask.is-sel').getAttribute('data-request')
  await bar(page).getByRole('button', { name: 'Next request' }).click()
  await expect(pager.locator('.num')).toHaveText('2/2')
  await expect(page.locator('.doc .ask.is-sel')).not.toHaveAttribute('data-request', first ?? '')
  await expect(bar(page).getByRole('button', { name: 'Next request' })).toBeDisabled()
  // One decided, the bar decides the other, and the session asks on.
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect(spoken(page)).toHaveText('Allowed')
  await expect(asks(page)).toHaveCount(1)
  await expect(page.locator('.doc .ask.is-sel')).toHaveAttribute('data-request', first ?? '')
  await expect(pager).toHaveCount(0)
  // A choice in the turns is the one the bar decides.
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(allowed).toBe(before + 2)
  await expect(asks(page)).toHaveCount(0)
})

test('decides what a session asks with chords from anywhere on a wide screen, once its bar holds still', async ({
  browser,
}) => {
  const { context, page } = await desktop(browser)
  try {
    // The page's clock, which the test stands still to act inside a moment.
    await page.clock.install()
    await open(page, api)
    // Counts the times the bar held still, which a moment is too short to poll for.
    await page.evaluate(() => {
      const w = window as unknown as { held: number }
      w.held = 0
      let was = false
      new MutationObserver(() => {
        const now = !!document.querySelector('.island.decision.arming')
        if (now && !was) w.held++
        was = now
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    })
    const held = () => page.evaluate(() => (window as unknown as { held: number }).held)
    await prompt(page, 'block')
    const decide = bar(page)
    // As it shows it holds still for a moment, before any chord can decide.
    await expect.poll(held).toBe(1)
    await expect(decide).not.toHaveClass(/arming/)
    const height = (await decide.boundingBox())?.height
    expect(height).toBeGreaterThanOrEqual(44)
    await expect(decide.getByRole('button', { name: 'Deny', exact: true })).toHaveAttribute(
      'title',
      /^Deny \((⌘|Ctrl)⌫\)$/,
    )
    const no = decide.getByRole('button', { name: 'Deny with note' })
    await expect(no).toHaveAttribute('title', /^Deny with a note \(⇧(⌘|Ctrl)⌫\)$/)
    // With Shift, the note opens, which Escape closes, back where it was;
    // the bar holds still again as each changes what it does. The clock's
    // date stands still at the time the test reads, so it stops there
    // however long the browser takes in between.
    const now = await page.evaluate(() => Date.now())
    await page.clock.setFixedTime(now)
    await page.clock.pauseAt(now)
    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    const reason = page.getByRole('textbox', { name: 'Reason' })
    await expect(reason).toBeFocused()
    // While it holds still, Enter in the note decides nothing.
    await reason.press('ControlOrMeta+Enter')
    await expect(decide).toHaveClass(/arming/)
    // The clock, its date too, goes on from there.
    await page.clock.setSystemTime(now)
    await page.clock.resume()
    await expect.poll(held).toBe(2)
    await expect(decide).not.toHaveClass(/arming/)
    await expect(reason).toBeFocused()
    expect((await decide.boundingBox())?.height).toBe(height)
    await page.keyboard.press('Escape')
    await expect(reason).toHaveCount(0)
    await expect(no).toBeFocused()
    // Without, it denies.
    await expect.poll(held).toBe(3)
    await expect(decide).not.toHaveClass(/arming/)
    await page.keyboard.press('ControlOrMeta+Backspace')
    await expect.poll(() => said(api).at(-1)).toMatch(/^hook:deny/)
    await idle(api)
    // With Enter, it allows.
    await prompt(page, 'block')
    await expect(decide.getByRole('button', { name: 'Allow' })).toBeVisible()
    await expect.poll(held).toBe(4)
    await expect(decide).not.toHaveClass(/arming/)
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
  } finally {
    await context.close()
  }
})

test('sends the comments on its changes as a review, with what is written, from chips over the box', async ({
  page,
}) => {
  await paired(page)
  // Comments the person said on lines of its changes, as the tab keeps them.
  const comment = (line: number, text: string) => ({
    file: 'internal/parse.go',
    line,
    removed: false,
    code: `x := ${line}`,
    hash: line,
    before: [],
    after: [],
    text,
  })
  const kept = [comment(3, 'Name it for what it parses'), comment(9, 'Drop this')]
  await page.addInitScript(
    ({ key, kept }) => {
      if (!sessionStorage.getItem('seeded')) sessionStorage.setItem(key, kept)
      sessionStorage.setItem('seeded', '1')
    },
    { key: `tmag.comments.a:/${docs.session}`, kept: JSON.stringify(kept) },
  )
  const sent: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/v2/act') sent.push(r.postDataJSON().text)
  })
  await open(page, docs)
  const chips = page.locator('.composer .chip')
  await expect(chips).toHaveCount(2)
  await expect(chips.first()).toContainText('parse.go:3')
  await expect(chips.first().locator('.chip-t')).toHaveText('Name it for what it parses')
  await page.getByRole('button', { name: 'Remove the comment on internal/parse.go:9' }).click()
  await expect(chips).toHaveCount(1)
  // With nothing written, the button sends the review alone; with words,
  // they go first.
  await expect(page.getByRole('button', { name: 'Send review' })).toBeEnabled()
  await page.getByRole('textbox', { name: 'Message' }).fill('Look at these.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(chips).toHaveCount(0)
  expect(sent).toEqual(['Look at these.\n\ninternal/parse.go:3: Name it for what it parses\n> x := 3'])
  await idle(docs)
})

test('holds the next prompt while one is on its way, from whichever screen it went', async ({ page }) => {
  await paired(page)
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  await page.route(
    (url) => url.pathname === '/v2/act',
    async (route) => {
      await held
      await route.continue()
    },
  )
  await page.goto('/')
  await unfold(page)
  await tap(page, docs)
  await prompt(page, 'on its way')
  await back(page)
  await unfold(page)
  await tap(page, docs)
  await page.getByRole('textbox', { name: 'Message' }).fill('the next one')
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  release()
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
  await expect.poll(() => said(docs)).toContain('on its way')
})

test('takes a prompt whose answer never comes as one that may or may not have gone, and sends again', async ({
  page,
}) => {
  await page.clock.install()
  await paired(page)
  // tmag delivers the prompt; what it answers never reaches the page.
  const answer = hold()
  await page.route(
    (url) => url.pathname === '/v2/act',
    async (route) => {
      await route.fetch()
      await answer.held
      await route.abort().catch(() => {})
    },
  )
  // The world's agents outlive a test: count what this one sends.
  const lost = () => said(docs).filter((line) => line === 'whose answer is lost').length
  const before = lost()
  try {
    await open(page, docs)
    await prompt(page, 'whose answer is lost')
    await expect.poll(() => said(docs).at(-1)).toBe('whose answer is lost')
    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('the next one')
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
    // Past the time tmag serve takes at most to answer an action.
    await page.clock.fastForward(150_000)
    await expect(spoken(page)).toHaveText(
      'The computer did not say how it went, so it may or may not have happened: check before trying again.',
    )
    // The prompt comes back to its box, before what was written meanwhile,
    // for the person to send again or not; the page sent it once.
    await expect(message).toHaveValue('whose answer is lost\n\nthe next one')
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
    expect(lost()).toBe(before + 1)
  } finally {
    answer.go()
  }
})

test("shows a session's screen or changes as its address says, and keeps it across a reload", async ({ page }) => {
  await paired(page)
  await page.goto(`/#/s/${api.session}/screen`)
  await expect(lens(page, 'Screen')).toHaveAttribute('aria-selected', 'true')
  await expect(screen(page)).toContainText('ready')
  await page.reload()
  await expect(lens(page, 'Screen')).toHaveAttribute('aria-selected', 'true')
  // Switching takes no entry of its own: back leaves the session.
  const entries = await page.evaluate(() => history.length)
  await lens(page, 'Turns').click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  expect(await page.evaluate(() => history.length)).toBe(entries)
  await lens(page, 'Changes').click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/changes$`))
})

test("says what another session waits for in a toast, dark over the computer's window and as the page is elsewhere", async ({
  page,
}) => {
  await paired(page)
  await page.goto(`/#/s/${docs.session}/screen`)
  await expect(screen(page)).toContainText('ready')
  person(`tmag send ${api.session} block`)
  const toast = page.locator('.toast')
  await expect(toast.locator('.toast-t')).toHaveText('api asks permission')
  const light = () => toast.evaluate((e) => getComputedStyle(e).color).then(lightness)
  await expect.poll(light).toBeGreaterThan(0.6)
  await lens(page, 'Turns').click()
  await expect.poll(light).toBeLessThan(0.4)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(light).toBeGreaterThan(0.6)
  await toast.getByRole('link', { name: 'Open' }).click()
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test("gives a session's name a line of its own, and says its branch on one line under it", async ({ page }) => {
  // A project named as real ones are, on a branch named as real ones are.
  const top = '/home/me/src/tmux-agent-experience'
  const repo = { top, main: top, branch: 'feat/client-craft-keeps-its-caption-on-one-line' }
  await placesAs(page, (places) => ({
    ...places,
    recent: [{ dir: session(api)?.cwd, at: '2026-11-30T02:00:00Z', repo }, ...(places.recent as unknown[])],
  }))
  await paired(page, '', 'two')
  await open(page, api)
  const name = page.locator('.p-t')
  const meta = page.locator('.p-sub .meta')
  // Its agent comes first, then its branch, its computer, and what it does
  // since when.
  await expect(meta).toHaveText(
    /^claude(Claude Code)? · feat\/client-craft-keeps-its-caption-on-one-line · .+ · idle (now|\d+[smhd])$/,
  )
  await expect(meta.locator('.tag')).toHaveAttribute('title', 'Claude Code')
  // Nothing shares the name's line but the bar's actions.
  const title = await name.boundingBox()
  const line = await meta.boundingBox()
  expect((title?.y ?? 0) + (title?.height ?? 0)).toBeLessThanOrEqual(line?.y ?? 0)
  await expect(page.locator('.p-head .br')).toHaveCount(1)
  // The line is one: where it runs past the bar its branch gives way, cut
  // at its end, and what the session does since when stays whole.
  const sub = await page.locator('.p-tstack > .p-sub').evaluate((e) => ({
    height: e.getBoundingClientRect().height,
    line: Number.parseFloat(getComputedStyle(e).lineHeight),
  }))
  expect(sub.height).toBeLessThanOrEqual(sub.line + 1)
  const cut = await meta.locator(':scope > span', { has: page.locator('.br') }).evaluate((e) => ({
    ellipsis: getComputedStyle(e).textOverflow,
    over: e.scrollWidth > e.clientWidth,
  }))
  expect(cut).toEqual({ ellipsis: 'ellipsis', over: true })
  const state = await meta.getByText(/^idle/).evaluate((e) => {
    const r = e.getBoundingClientRect()
    return r.right <= (e.closest('.p-sub')?.getBoundingClientRect().right ?? 0) + 0.5
  })
  expect(state).toBe(true)
})

test("names a session by its last prompt's first line, without the line tmag writes over an agent's", async ({
  browser,
}, info) => {
  const { context, page } = await desktop(browser)
  try {
    addTurn(api, {
      id: `p-name-${info.project.name}`,
      prompt: `Name it after this on ${info.project.name}\nand not this`,
      reply: 'Named.',
    })
    await open(page, api)
    const name = page.locator('.sh-title')
    await expect(name).toHaveText(`Name it after this on ${info.project.name}`)
    addTurn(api, {
      id: `p-name-peer-${info.project.name}`,
      peer: `[tmag] From codex 0b000000, another agent.\nFix the flaky test on ${info.project.name}\nwith care`,
      reply: 'Fixed.',
    })
    await page.reload()
    await expect(name).toHaveText(`Fix the flaky test on ${info.project.name}`)
    // Its head says what it is beside its name, on one line.
    await expect(page.locator('.sh-meta .tag')).toHaveAttribute('title', 'Claude Code')
    await expect(page.locator('.d-stage-head .sh-g')).toBeVisible()
    // In a narrower window what it says beside the name gives way first:
    // the name is cut only once that has, and keeps the room the head has left.
    await page.setViewportSize({ width: 960, height: 720 })
    await expect(page.locator('.d-list')).toBeVisible()
    const width = (e: Element) => e.getBoundingClientRect().width
    // Cut by more than a box's rounding to whole pixels.
    const cut = await name.evaluate((e) => e.scrollWidth > e.clientWidth + 1)
    if (cut) expect(await page.locator('.sh-meta').evaluate(width)).toBeLessThan(1)
    expect(await name.evaluate(width)).toBeGreaterThan(160)
  } finally {
    await context.close()
  }
})

test("gives a session's lenses a segmented control under its line, each label in the middle of a finger's target", async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  const tabs = page.getByRole('tab')
  await expect(tabs.first()).toHaveText('Turns')
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  const meta = await page.locator('.p-sub .meta').boundingBox()
  const first = await tabs.first().boundingBox()
  for (const tab of await tabs.all()) {
    const box = await tab.evaluate((e) => {
      const r = e.getBoundingClientRect()
      // A finger a little above or below the segment presses it still.
      const x = r.left + r.width / 2
      const reach = [r.top - 5, r.bottom + 5].every((y) => e.contains(document.elementFromPoint(x, y)))
      return { top: r.top, reach }
    })
    expect(box.top).toBeGreaterThanOrEqual((meta?.y ?? 0) + (meta?.height ?? 0))
    expect(box.top).toBeCloseTo(first?.y ?? 0, 0)
    const around = await room(tab)
    expect(Math.abs(around.above - around.below)).toBeLessThanOrEqual(1)
    expect(Math.abs(around.left - around.right)).toBeLessThanOrEqual(1)
    expect(box.reach).toBe(true)
  }
})

test('scrolls nothing sideways on a phone but a screen too wide to read: code and tables fit', async ({
  page,
}, info) => {
  await paired(page)
  addTurn(api, {
    id: 'p-wide',
    prompt: 'Paste the output.',
    reply: [
      '```',
      `ok  \tgithub.com/example/api/internal/client\t0.412s\tcoverage: 87.5% of statements in ./internal/client/... ${'x'.repeat(80)}`,
      '```',
      '',
      '| Case | Before | After | Note |',
      '| --- | --- | --- | --- |',
      `| 503 once | fails | 1 retry, 100 ms | ${'a long note '.repeat(12)}|`,
    ].join('\n'),
  })
  await open(page, api)
  await expect(page.locator('.reply').last()).toContainText('coverage')
  const sideways = () =>
    page.evaluate(() => {
      const wide: string[] = []
      if (document.documentElement.scrollWidth > document.documentElement.clientWidth) wide.push('page')
      for (const e of document.querySelectorAll<HTMLElement>('.p-page *')) {
        const s = getComputedStyle(e)
        if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && e.scrollWidth > e.clientWidth + 1)
          wide.push(`${e.tagName.toLowerCase()}.${e.className}`)
      }
      return wide
    })
  expect(await sideways()).toEqual([])
  // A pane too wide for the phone at a size to read pans (D11): its ink is
  // the one thing that scrolls sideways.
  await lens(page, 'Screen').click()
  const tty = tmux('display-message', '-p', '-t', `main:${api.name}`, '#{pane_tty}').trim()
  appendFileSync(tty, `\r\n${'wide '.repeat(30)}${info.project.name}\r\n`)
  await expect(screen(page)).toContainText(info.project.name)
  await expect(page.locator('.p-ink')).toHaveAttribute('data-mode', 'pan')
  expect(await sideways()).toEqual(['div.p-ink'])
})

test('gives the columns of a table the room what they hold asks, so a value keeps to its line', async ({ page }) => {
  await paired(page)
  addTurn(api, {
    id: 'p-table',
    prompt: 'What does the retry change?',
    reply: [
      '| Case | Before | After |',
      '| --- | --- | --- |',
      '| 503 once | fails | fails after 700 ms |',
      '',
      '| File | Change |',
      '| --- | --- |',
      `| retry.go | ${'Retries a request the server refused, with a backoff that doubles. '.repeat(4)}|`,
    ].join('\n'),
  })
  await open(page, api)
  const tables = page.locator('.reply').last().locator('table')
  const [table, notes] = [tables.first(), tables.last()]
  await expect(table.locator('td').last()).toHaveText('fails after 700 ms')
  // How many lines a cell's text takes.
  const lines = (cell: Locator) =>
    cell.evaluate((td) => {
      const range = document.createRange()
      range.selectNodeContents(td)
      return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size
    })
  // The value after reads on one line, which a column as narrow as the
  // others would break between its number and its unit.
  expect(await lines(table.locator('td').last())).toBe(1)
  const [before, after] = await Promise.all([
    table.locator('th').nth(1).boundingBox(),
    table.locator('th').nth(2).boundingBox(),
  ])
  expect(before?.width ?? 0).toBeLessThan((after?.width ?? 0) - 24)
  // A long note beside a short value wraps, and leaves the value its word.
  expect(await lines(notes.locator('td').first())).toBe(1)
  expect(await lines(notes.locator('td').last())).toBeGreaterThan(3)
})

test('approves a plan, which the turns show as the agent wrote it', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'plan')
  const ask = asks(page)
  await expect(ask.locator('.ask-kind')).toHaveText('· plan')
  await expect(ask.locator('.plan h1')).toHaveText('Fix the parser')
  await expect(ask.locator('.plan ol > li')).toHaveCount(3)
  // The session says what it asks, as its first request does: a plan to approve.
  await expect(page.locator('.p-sub .meta')).toContainText('asks to approve a plan')
  await expect(bar(page).getByRole('button', { name: 'Keep planning…' })).toBeVisible()
  await bar(page).getByRole('button', { name: 'Approve' }).click()
  await expect(spoken(page)).toHaveText('Approved')
  await expect(ask).toHaveCount(0)
  await expect.poll(() => said(api).at(-1)).toMatch(/^hook:allow/)
})

test('says when a request can no longer be answered from here, and opens the screen where it still asks', async ({
  page,
}) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/request',
    (route) =>
      route.fulfill({
        status: 409,
        json: {
          schema: 'tmag/v2',
          error: { code: 'refused:unsupported', message: 'refused (unsupported): no answer hook waits on request' },
        },
      }),
  )
  await open(page, api)
  await prompt(page, 'block')
  await expect(bar(page)).toContainText('tmag can no longer answer this from here.')
  await expect(asks(page)).toContainText('Answer it in its terminal.')
  await expect(bar(page).getByRole('button', { name: 'Allow' })).toHaveCount(0)
  await bar(page).getByRole('button', { name: 'Open its screen' }).click()
  await expect(lens(page, 'Screen')).toHaveAttribute('aria-selected', 'true')
  await expect(screen(page)).toBeVisible()
  // The agent's own dialog still waits; answer it so that the session goes on.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.goto(`/#/s/${api.session}`)
  await page.reload()
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('copies a reply, and a block of code in it, as the agent wrote them', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'android', 'the clipboard is read back in Chromium')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await paired(page)
  addTurn(api, {
    id: 'p-copy',
    prompt: 'Show the command.',
    reply: 'Run this:\n\n```sh\ngo test ./internal/...\n```\n\nThen push.',
  })
  await open(page, api)
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
  await page.getByRole('button', { name: 'Copy the reply' }).last().click()
  await expect(spoken(page)).toHaveText('Copied')
  await expect.poll(clipboard).toBe('Run this:\n\n```sh\ngo test ./internal/...\n```\n\nThen push.')
  await page.locator('.reply').last().locator('figure.code [data-copy]').click()
  await expect.poll(clipboard).toBe('go test ./internal/...\n')
})

test('shows all of a reply tmag cut, where it stays, and copies any reply tmag cut whole', async ({ page }, info) => {
  await copies(page)
  await paired(page)
  const first = long(`first on ${info.project.name}`)
  const second = long(`second on ${info.project.name}`)
  addTurn(api, { id: `p-first-${info.project.name}`, prompt: `Write it all on ${info.project.name}`, reply: first })
  addTurn(api, { id: `p-second-${info.project.name}`, prompt: `And more on ${info.project.name}`, reply: second })
  const reads: string[] = []
  page.on('request', (r) => new URL(r.url()).searchParams.has('turn') && reads.push(r.url()))
  await open(page, api)
  const one = turnOf(page, `Write it all on ${info.project.name}`)
  const two = turnOf(page, `And more on ${info.project.name}`)
  const all = (t: Locator) => t.getByRole('button', { name: 'Show all of the reply' })
  const last = async () => (await copied(page)).at(-1)
  await expect(two.locator('.reply')).toContainText(`second on ${info.project.name}, line 0`)
  await expect(two.locator('.reply')).not.toContainText('The end of second')
  // All of the last reply unfolds under where the person reads, at the end
  // of the turns: the last line tmag left whole stays where it showed.
  await turns(page).evaluate((e) => {
    e.scrollTop = e.scrollHeight
  })
  const lines = ((await two.locator('.reply').textContent()) ?? '').trim().split('\n')
  const kept = lines.at(-2) ?? ''
  expect(kept).toMatch(/^second on .*, line \d+$/)
  const before = await shownAt(two.locator('.reply'), kept)
  await all(two).click()
  await expect(two.locator('.reply')).toContainText(`The end of second on ${info.project.name}.`)
  await expect(all(two)).toHaveCount(0)
  await expect(page.getByText(`The end of second on ${info.project.name}.`)).not.toBeInViewport()
  expect(Math.abs((await shownAt(two.locator('.reply'), kept)) - before)).toBeLessThanOrEqual(1)
  // A turn that is not the last, opened, is copied whole too.
  await page.locator('button.turn-c', { hasText: `Write it all on ${info.project.name}` }).click()
  await expect(one.locator('.reply')).not.toContainText('The end of first')
  await one.getByRole('button', { name: 'Copy the reply' }).click()
  await expect(spoken(page)).toHaveText('Copied')
  await expect.poll(last).toBe(first)
  await all(one).click()
  await expect(one.locator('.reply')).toContainText(`The end of first on ${info.project.name}.`)
  // What shows whole is copied as it shows, read no more.
  const read = reads.length
  await one.getByRole('button', { name: 'Copy the reply' }).click()
  await expect.poll(() => copied(page)).toHaveLength(2)
  expect(await last()).toBe(first)
  expect(reads).toHaveLength(read)
})

test('shows what arrives as the person reads simply there: what they sent, its reply and what the session asks', async ({
  page,
}, info) => {
  const name = info.project.name
  addTurn(api, { id: `p-there-${name}`, prompt: `Be there on ${name}`, reply: `There on ${name}.` })
  await copies(page)
  await paired(page)
  await open(page, api)
  const before = turnOf(page, `Be there on ${name}`)
  await expect(before.locator('.reply')).toHaveText(`There on ${name}.`)
  await expect(before.getByRole('button', { name: 'Copy the reply' })).toBeVisible()
  await rest(page)
  // What the person sends shows where it goes as it goes, and its reply as
  // its turn ends; the way to copy the reply before it, short, goes as the
  // turn after it comes. Nothing of it moves.
  const text = `there at once on ${name}`
  const sending = await ran(page, '.turns')
  await prompt(page, text)
  await expect(turnOf(page, text).locator('.reply')).toHaveText(`answered: ${text}`)
  await expect(before.getByRole('button', { name: 'Copy the reply' })).toHaveCount(0)
  expect(await sending()).toEqual([])
  // What the session asks shows as it asks it, the turn that runs as it
  // runs.
  const asking = await ran(page, '.turns')
  await prompt(page, 'block')
  await expect(asks(page).locator('.ask-cmd')).toHaveText('date')
  expect(await asking()).toEqual([])
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('changes the island from the box to the bar as a session asks, and back as the person decides, at once', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
  await rest(page)
  // Nothing moves on the island, nor on what it holds, but the guard that
  // says the bar's buttons hold still.
  const island = () => ran(page, '.island, .island > *', false)
  const guarded = (all: string[]) => all.filter((a) => !a.startsWith('guard '))
  const asking = await island()
  await prompt(page, 'block')
  await expect(bar(page)).toBeVisible()
  await rest(page)
  expect(guarded(await asking())).toEqual([])
  const deciding = await island()
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
  await rest(page)
  expect(guarded(await deciding())).toEqual([])
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('keeps the bar mounted on Changes and decides only after Review request opens it', async ({ page, browser }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  const { context, page: wide } = await desktop(browser)
  try {
    await open(wide, api)
    for (const p of [page, wide]) {
      const decide = bar(p)
      await expect(decide.getByRole('button', { name: 'Allow' })).toBeEnabled()
      await expect(decide).not.toHaveClass(/arming/)
      await rest(p)
      const island = await decide.elementHandle()
      const turning = await ran(p, '.island, .island > *', false)
      await lens(p, 'Changes').click()
      await expect(decide).toHaveClass(/is-collapsed/)
      await rest(p)
      expect(await turning()).toEqual([])
      expect(await decide.evaluate((e, original) => e === original, island)).toBe(true)
      expect((await decide.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      const review = decide.getByRole('button', { name: 'Review request' })
      await expect(review).toBeVisible()
      await expect(decide.getByRole('button', { name: 'Allow' })).toHaveCount(0)
      // Past the 350 ms guard, the collapsed bar must still ignore the chord.
      await p.waitForTimeout(400)
      await p.keyboard.press('ControlOrMeta+Enter')
      await p.evaluate(() => {
        const w = window as unknown as { armed: number }
        w.armed = 0
        let was = false
        new MutationObserver(() => {
          const now = !!document.querySelector('.island.decision.arming')
          if (now && !was) w.armed++
          was = now
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
      })
      const now = await p.evaluate(() => Date.now())
      await p.clock.setFixedTime(now)
      await p.clock.pauseAt(now)
      await review.click()
      await expect(decide.locator('.ask .ask-cmd')).toHaveText('date')
      // Expanding rearms the guard and rejects an immediate approval chord.
      await expect(decide).toHaveClass(/arming/)
      await p.keyboard.press('ControlOrMeta+Enter')
      await expect(decide).toHaveClass(/arming/)
      expect(session(api)?.state).toBe('blocked')
      await p.clock.setSystemTime(now)
      await p.clock.resume()
      await expect.poll(() => p.evaluate(() => (window as unknown as { armed: number }).armed)).toBe(1)
      await expect(decide).not.toHaveClass(/arming/)
      await expect(lens(p, 'Changes')).toHaveAttribute('aria-selected', 'true')
      expect(session(api)?.state).toBe('blocked')
    }
    await bar(wide).getByRole('button', { name: 'Allow' }).click()
    await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
    await expect(lens(wide, 'Changes')).toHaveAttribute('aria-selected', 'true')
  } finally {
    await context.close()
  }
})

test('opens the full input of what a session asks as a fold, and closes it as one', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  const full = asks(page).getByRole('button', { name: 'Full input' })
  await expect(full).toBeVisible()
  await rest(page)
  // It grows from nothing as it opens, its chevron turning, and closes
  // back to nothing.
  const opening = seen(page, '.doc .ask .fold')
  await full.click()
  expect((await opening).names).toContain('grid-template-rows')
  await expect(asks(page).locator('.ask-json')).toContainText('date')
  await expect.poll(() => turned(full)).toBe(true)
  await rest(page)
  const closing = seen(page, '.doc .ask .fold.out')
  await full.click()
  expect((await closing).names).toContain('grid-template-rows')
  await expect(asks(page).locator('.ask-json')).toHaveCount(0)
  await bar(page).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('puts the box back to a line at once as what it held is sent', async ({ page }) => {
  await paired(page)
  await open(page, api)
  const box = page.getByRole('textbox', { name: 'Message' })
  await box.fill('at once\nfrom the second line\nand the third\nto one')
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
  const tall = await box.evaluate((e) => e.getBoundingClientRect().height)
  // How tall it is at each frame from the press on.
  const went = await box.evaluate(
    (e) =>
      new Promise<number[]>((done) => {
        const out: number[] = []
        const look = () => {
          out.push(e.getBoundingClientRect().height)
          if (out.length >= 20) return done(out)
          requestAnimationFrame(look)
        }
        document.querySelector<HTMLElement>('button[aria-label="Send"]')?.click()
        requestAnimationFrame(look)
      }),
  )
  await expect(page.locator('.reply').last()).toHaveText('answered: to one')
  const short = await box.evaluate((e) => e.getBoundingClientRect().height)
  expect(short).toBeLessThan(tall)
  // No frame shows it between the height it had and a line's.
  expect(went.filter((h) => Math.abs(h - tall) > 0.5 && Math.abs(h - short) > 0.5)).toEqual([])
  expect(went.at(-1)).toBeCloseTo(short, 0)
})

test('goes to the end of the turns at once as the person asks', async ({ page }, info) => {
  addTurn(api, {
    id: `p-end-${info.project.name}`,
    prompt: `Go on at length on ${info.project.name}`,
    reply: paragraphs(12, 'at length'),
  })
  await paired(page)
  await open(page, api)
  await expect(page.locator('.reply').last()).toContainText('at length, paragraph 11')
  const end = page.getByRole('button', { name: 'Go to the end' })
  await turns(page).evaluate((e) => {
    e.dispatchEvent(new WheelEvent('wheel'))
    e.scrollTop = 0
  })
  await expect(end).toBeVisible()
  await rest(page)
  // Pressed, it is at the end in the frame after, and stays there: no frame
  // shows it on its way.
  const left = await turns(page).evaluate(
    (e) =>
      new Promise<number[]>((done) => {
        const out: number[] = []
        const look = () => {
          out.push(e.scrollHeight - e.scrollTop - e.clientHeight)
          if (out.length >= 10) return done(out)
          requestAnimationFrame(look)
        }
        document.querySelector<HTMLElement>('.to-end button')?.click()
        requestAnimationFrame(look)
      }),
  )
  expect(left.filter((px) => px >= 2)).toEqual([])
  await expect(end).toHaveCount(0)
})
