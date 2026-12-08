import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { type Browser, expect, type Locator, type Page, type Route, test } from '@playwright/test'
import type { Credential, Startable } from '../src/contract'
import {
  type Agent,
  type At,
  addTurn,
  admitted,
  agents,
  attach,
  compares,
  credential,
  credentialBy,
  fakes,
  fresh,
  origin,
  pairingCode,
  paneOf,
  person,
  port,
  said,
  serves,
  session,
  startable,
  startServe,
  stopServe,
  titles,
  tmux,
  tmuxOn,
} from './world'

const { api, web, docs, ops } = agents

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

// paired gives the page a credential of its own on each computer, as pairing
// would have, before it first loads; what the page keeps after that it keeps.
async function paired(page: Page, ...at: At[]): Promise<Credential[]> {
  const all = await Promise.all((at.length ? at : ['' as At]).map(credential))
  const saved = all.map((credential, i) => ({ name: at[i] ?? '', credential }))
  await page.addInitScript((s) => {
    if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
  }, saved)
  return all
}

// infoAs answers a read of what a computer is with what it says, as doc
// changes it: the instance it names stays.
async function infoAs(route: Route, doc: Record<string, unknown>) {
  const res = await route.fetch()
  await route.fulfill({ response: res, json: { ...(await res.json()), ...doc } })
}

const open = (page: Page, a: Agent) => page.goto(`/#/${a.at ? `${a.at}/` : ''}s/${a.session}`)

/** An agent's row in a list, whatever other rows say of it. */
const row = (page: Page, a: Agent) => page.locator('li.row', { has: page.locator(`a[href$="s/${a.session}"]`) })

/** Opens an agent's session from its row. */
const tap = (page: Page, a: Agent) => row(page, a).locator('.row-link').click()

/** Goes back, as the page's own back does. */
const back = (page: Page) => page.getByRole('button', { name: 'Back' }).click()

/** The start sheet in the directory of an agent's session. */
const startIn = (page: Page, a: Agent, at = '') =>
  page.goto(`/#/${at ? `${at}/` : ''}start/${encodeURIComponent(session(a)?.cwd ?? '')}`)

/** The directory the start sheet chose, which the person may change. */
const picked = (page: Page) => page.getByRole('button', { name: /^Directory .*, change it$/ })

/** Chooses one of a few on the start sheet by its cell, whose radio is read and not seen. */
const choose = (page: Page, name: string) =>
  page.locator('label.choice', { has: page.getByRole('radio', { name, exact: true }) }).click()

// placesAs answers a read of where agents may start with what the computer
// says, as change rewrites it, as a later or an older tmag would say it,
// once until, if given, is done.
async function placesAs(
  page: Page,
  change: (places: Record<string, unknown>) => Record<string, unknown>,
  until?: Promise<void>,
) {
  await page.route(
    (url) => url.pathname === '/v2/dirs' && !url.searchParams.has('dir'),
    async (route) => {
      await until
      const res = await route.fetch()
      const doc = await res.json()
      await route.fulfill({ response: res, json: { ...doc, places: change(doc.places) } })
    },
  )
}

/** A promise a test holds an answer on, and the function that lets it go. */
function hold(): { held: Promise<void>; go: () => void } {
  let go = () => {}
  const held = new Promise<void>((r) => {
    go = r
  })
  return { held, go }
}

/** The computers this device works with, on their own page. */
async function computers(page: Page) {
  await page.getByRole('link', { name: 'Computers' }).click()
  await expect(page.getByRole('heading', { name: 'Computers' })).toBeVisible()
  return page.locator('.computer')
}

/** A device's row among those a computer admits, by the id tmag auth names it by. */
const device = (list: Locator, id: string) => list.locator(`.device[data-id="${id}"]`)

/** What the computers say of this device: its row among the devices a computer admits, or its credential. */
const thisDevice = (list: Locator) =>
  serves('credentials')
    ? list.locator('.device', { has: list.page().locator('.tag', { hasText: 'this device' }) }).locator('.label')
    : list.locator('.this-device')

// copies keeps what the page copies in the page, in place of the clipboard,
// which not every browser lets a test read.
const copies = (page: Page) =>
  page.addInitScript(() => {
    const copied: string[] = []
    Object.assign(window, { copied })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    })
  })

/** What the page copied, as copies keeps it. */
const copied = (page: Page) => page.evaluate(() => (window as unknown as { copied: string[] }).copied)

// quiet makes every computer's watch say it runs no session and shows only
// the panes given, and stay open, while every other request goes on.
const quiet = (page: Page, panes: unknown[] = []) =>
  page.addInitScript((panes) => {
    const real = window.fetch.bind(window)
    window.fetch = (input, init) => {
      if (!String(input).includes('/v2/watch')) return real(input, init)
      const none = `id: 1\nevent: doc\ndata: ${JSON.stringify({ type: 'snapshot', seq: 1, sessions: [], panes })}\n\n`
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(none))
          init?.signal?.addEventListener('abort', () => c.error(init.signal?.reason))
        },
      })
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
    }
  }, panes)

// watchable lets a test end every computer's watch, and keep it from
// starting again until it lets it, while every other request goes on.
async function watchable(page: Page) {
  await page.addInitScript(() => {
    const real = window.fetch.bind(window)
    let down = false
    let cut = new AbortController()
    addEventListener('watch-down', () => {
      down = true
      cut.abort()
    })
    addEventListener('watch-up', () => {
      down = false
      cut = new AbortController()
    })
    window.fetch = (input, init) => {
      if (!String(input).includes('/v2/watch')) return real(input, init)
      if (down) return Promise.reject(new TypeError('the watch is down'))
      // A signal of its own that either aborts, which their listeners keep
      // alive: WebKit lets a signal AbortSignal.any made be collected, and
      // the watch then never ends.
      const both = new AbortController()
      for (const s of [cut.signal, init?.signal]) s?.addEventListener('abort', () => both.abort(s.reason))
      return real(input, { ...init, signal: both.signal })
    }
  })
  return {
    down: () => page.evaluate(() => dispatchEvent(new Event('watch-down'))),
    up: () => page.evaluate(() => dispatchEvent(new Event('watch-up'))),
  }
}

// chevron says where the chevron of a control that shows more sits: how
// far after its words, and how far short of the right edge of the room the
// control gives what it holds.
const chevron = (control: Locator) =>
  control.evaluate((e) => {
    const icon = e.querySelector('svg.icon')?.getBoundingClientRect()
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

/** Whether a finger anywhere on a finger's target, 44 px tall around a
 * control's middle, presses it, past what is drawn. */
const fingered = (control: Locator) =>
  control.evaluate((e) => {
    const r = e.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    return [y - 21, y + 21].every((at) => e.contains(document.elementFromPoint(x, at)))
  })

/** Whether a control's chevron is turned, as it is while what it folds shows. */
const turned = (control: Locator) =>
  control.locator('svg.icon').evaluate((e) => getComputedStyle(e).transform !== 'none')

async function idle(a: Agent) {
  await expect.poll(() => session(a)?.state, { timeout: 15_000 }).toBe('idle')
}

async function prompt(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}

// What the page's Content-Security-Policy refused while a test ran: a
// stylesheet of an Axiom element whose version moved from its hash, or
// anything the page should not load. Every test fails on one.
const refusals = new WeakMap<Page, string[]>()

test.beforeEach(({ page }) => {
  const refused: string[] = []
  refusals.set(page, refused)
  page.on('console', (m) => m.text().includes('Content Security Policy') && refused.push(m.text()))
})

test.afterEach(async ({ page }) => {
  // A read the page polls for may be in a test's route as it ends.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  for (const a of Object.values(agents)) await idle(a)
  expect(refusals.get(page)).toEqual([])
})

test('pairs with a code and opens the session it was sent to', async ({ page }) => {
  await open(page, api)
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Code' }).fill('WRONGCODE')
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'That code is wrong, used or expired: get another. If another computer made it, name that computer.',
  )

  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode().toLowerCase())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.locator('header .name')).toHaveText('api')
  await back(page)
  for (const a of [api, web, docs]) await expect(row(page, a)).toBeVisible()
  await expect(thisDevice(await computers(page))).toContainText('e2e')
  // Its icons are its own.
  for (const icon of ['/favicon.svg', '/apple-touch-icon.png']) expect((await page.request.get(icon)).ok()).toBe(true)
})

test('says why a first pairing failed after the address changed meanwhile, and pairs again', async ({ page }) => {
  let go = () => {}
  const held = new Promise<void>((r) => {
    go = r
  })
  await page.route(
    (url) => url.pathname === '/v2/pair',
    async (route) => {
      await held
      await route.continue()
    },
  )
  await open(page, api)
  await page.getByRole('textbox', { name: 'Code' }).fill('WRONGCODE')
  await page.getByRole('button', { name: 'Pair' }).click()
  await page.goto('/#/')
  go()
  await expect(page.getByRole('alert')).toHaveText(
    'That code is wrong, used or expired: get another. If another computer made it, name that computer.',
  )
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(thisDevice(await computers(page))).toContainText('e2e')
})

test('goes back where the person came from, as the browser would', async ({ page }) => {
  await paired(page)
  // A session opened from a link goes up to the sessions in its place.
  await open(page, web)
  await expect(page.locator('header .name')).toHaveText('web')
  const entries = await page.evaluate(() => history.length)
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
  expect(await page.evaluate(() => history.length)).toBe(entries)
  // One opened from the inbox goes back to it, and forward to it again.
  await tap(page, api)
  await expect(page.locator('header .name')).toHaveText('api')
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
  await page.goForward()
  await expect(page.locator('header .name')).toHaveText('api')
  if (!serves('start')) return
  // What a session opens goes back to it, and it to the inbox, across a reload.
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'New agent here' }).click()
  await expect(page.getByRole('heading', { name: 'New agent' })).toBeVisible()
  await page.reload()
  await back(page)
  await expect(page.locator('header .name')).toHaveText('api')
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
})

test('finds the inbox where the person left it', async ({ page }) => {
  await paired(page)
  await page.setViewportSize({ width: 393, height: 320 })
  // A link to the projects, which the inbox now holds, opens the inbox.
  await page.goto('/#/projects')
  const list = page.locator('main.scroll')
  const last = page.locator('li.row .row-link').last()
  await expect(row(page, docs)).toBeVisible()
  await last.scrollIntoViewIfNeeded()
  const at = await list.evaluate((el) => el.scrollTop)
  expect(at).toBeGreaterThan(0)
  await last.click()
  await expect(page).toHaveURL(/#\/(\w+\/)?s\//)
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(at)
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

  const peer = page.locator('.prompt.from').last()
  await expect(peer.locator('.who')).toHaveText('from an agent')
  await expect(peer).toHaveClass(/folded/)
  // Its words carry a chevron right after them, which turns as all shows.
  const all = peer.getByRole('button', { name: 'Show all' })
  const after = (await chevron(all)).after
  expect(after).toBeGreaterThanOrEqual(2)
  expect(after).toBeLessThanOrEqual(8)
  await all.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  expect(await fingered(all)).toBe(true)
  await all.click()
  await expect(peer).not.toHaveClass(/folded/)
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
  await expect(page.locator('.turn')).toHaveCount(20)
  const older = page.locator('.timeline > .older')
  await expect(older).toHaveText('Its last 20 turns')
  await older.scrollIntoViewIfNeeded()
  const box = await older.boundingBox()
  const first = await page.locator('.turn').first().boundingBox()
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(first?.y ?? 0)
  const look = await older.evaluate((e) => [getComputedStyle(e).fontSize, getComputedStyle(e).color])
  const quiet = await page.locator('header .meta').evaluate((e) => getComputedStyle(e).color)
  expect(look).toEqual(['13px', quiet])
  // Fewer are all there are.
  many = 19
  await page.reload()
  await expect(page.locator('.turn')).toHaveCount(19)
  await expect(older).toHaveCount(0)
})

test('shows a prompt it sent until its turns show it, and then only there', async ({ page }) => {
  await paired(page)
  await open(page, docs)
  await expect(page.getByText('Reading its turns…')).toHaveCount(0)
  const sent = page.locator('.prompt.sent')
  const shown = page.locator('.prompt:not(.sent)', { hasText: /^block$/ })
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
    await expect(sent.locator('.who')).toHaveText('sent')
    await expect(sent).toContainText('block')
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

test('shows a prompt Claude Code folded as a paste as it was sent, in the turn it runs', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await expect(page.getByText('Reading its turns…')).toHaveCount(0)
  // Pasted into the idle session, a prompt of more than two line breaks is
  // one Claude Code folds, and writes between tags in its transcript.
  const text = 'A report in lines:\n- the first\n- the second\nsleep while it is read'
  await prompt(page, text)
  try {
    await expect(page.locator('.running .word')).toHaveText('working')
    await expect
      .poll(() => page.locator('.turn').last().locator('.prompt .text').textContent(), { timeout: 10_000 })
      .toBe(text)
    await expect(page.locator('.prompt.sent')).toHaveCount(0)
    expect(session(api)?.state).toBe('working')
  } finally {
    tmux('send-keys', '-t', paneOf(api).id, '/end', 'Enter')
  }
})

test('reads the turn that ended again until its reply is written', async ({ page }, info) => {
  await paired(page)
  await open(page, docs)
  await expect(page.locator('.timeline')).toBeVisible()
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

test('forgets the device without reading on after it', async ({ page }, info) => {
  const [c] = await paired(page)
  await open(page, docs)
  await expect(page.locator('.timeline')).toBeVisible()
  // The turn ends with its reply unwritten, so the page means to read it again.
  const text = `a task to leave on ${info.project.name}`
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('turns'),
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      const last = doc.turns?.at(-1)
      if (last?.reply === `answered: ${text}`) last.reply = ''
      await route.fulfill({ response: res, json: doc })
    },
  )
  await prompt(page, text)
  await expect(page.locator('.turn').last().locator('.muted')).toHaveText('No reply', { timeout: 15_000 })
  // A device this one paired goes with it, where the computer manages its
  // credentials over HTTP; another leaves them to the terminal.
  const tablet = serves('credentials') && c ? await credentialBy(c, 'tablet') : undefined
  await back(page)
  await computers(page)
  await page.getByRole('button', { name: 'Forget this computer' }).click()
  await expect(page.locator('.confirm')).toContainText(
    tablet ? 'which stops admitting this device, and the devices it paired: tablet.' : 'tmag auth revoke',
  )
  await page.getByRole('button', { name: 'Forget', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  if (tablet) {
    expect(admitted()).not.toContain(c?.id)
    expect(admitted()).not.toContain(tablet.id)
  }
  await page.waitForTimeout(3500)
  await expect(page.locator('.notice')).toHaveCount(0)
})

test('pairs another device from the page, and revokes it with the devices it paired', async ({ page, browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const [c] = await paired(page)
  await page.goto('/')
  const it = (await computers(page)).first()
  await expect(it.locator('.device').first()).toContainText('this device')
  // The ids tmag auth names the devices by are under them, once the person
  // asks for them, and in no row.
  await expect(it.locator('.device').first()).not.toContainText(c?.id ?? '-')
  const ids = it.locator('.ids')
  await expect(ids.locator('dl')).toBeHidden()
  await ids.locator('.disclose').click()
  const mine = ids.locator('.id-row').first()
  await expect(mine.locator('dt')).toHaveText('e2e · this device')
  await expect(mine.locator('dd')).toHaveText(c?.id ?? '')
  await ids.locator('.disclose').click()
  await expect(ids.locator('dl')).toBeHidden()
  // A device of the same name paired through this one elsewhere, which the
  // list does not show yet, is not the one a code made now is for.
  const earlier = c && (await credentialBy(c, 'tablet'))
  await it.getByRole('button', { name: 'Pair another device' }).click()
  const named = it.getByRole('textbox', { name: 'New device' })
  await expect(named).toHaveAccessibleDescription(
    'A new code cancels any unused one, also one made with tmag auth pair.',
  )
  await named.fill('tablet')
  await it.getByRole('button', { name: 'Make a code' }).click()
  await expect(it.locator('.invite')).toContainText(`Open ${origin} on it and enter the code.`)
  // It lasts ten minutes, and the bar under it runs down from all of them
  // as they pass.
  await expect(it.locator('.invite')).toContainText(/Works once, until \d{1,2}:\d\d/)
  const share = () =>
    it.locator('.validity-left').evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a)
  const first = await share()
  expect(first).toBeGreaterThan(0.9)
  expect(first).toBeLessThanOrEqual(1)
  await expect(device(it, earlier?.id ?? '-')).toHaveCount(1)
  await page.waitForTimeout(2500)
  await expect(it.locator('.invite .code')).toBeVisible()
  expect(await share()).toBeLessThan(first)

  // The other device enters the code on its own page, and this one sees it paired.
  const code = ((await it.locator('.invite .code').textContent()) ?? '').trim()
  const other = await browser.newContext()
  const there = await other.newPage()
  await there.goto(`${origin}/`)
  await there.getByRole('textbox', { name: 'Code' }).fill(code)
  await there.getByRole('button', { name: 'Pair' }).click()
  await expect(row(there, api)).toBeVisible()
  await expect(it.locator('.invite [role="status"]')).toHaveText('tablet is paired.')
  const [saved] = await there.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]'))
  const tablet: Credential = saved.credential
  await expect(device(it, tablet.id)).toContainText('Paired just now by e2e')
  await it.getByRole('button', { name: 'Done' }).click()

  // The tablet pairs a laptop of its own, which goes with it: until the
  // devices are read again, the confirmation warns of any it paired.
  const laptop = await credentialBy(tablet, 'laptop')
  let reread: () => void = () => {}
  const held = new Promise<void>((go) => {
    reread = go
  })
  await page.route(
    (url) => url.pathname === '/v2/credentials',
    async (route) => {
      await held
      await route.continue()
    },
  )
  await device(it, tablet.id).getByRole('button', { name: 'Revoke tablet' }).click()
  await expect(it.locator('.confirm p')).toHaveText('tablet stops working at once, and so do any devices it paired.')
  reread()
  await expect(it.locator('.confirm p')).toHaveText(
    'tablet stops working at once, and so do the devices it paired: laptop.',
  )
  await it.locator('.confirm').getByRole('button', { name: 'Revoke' }).click()
  await expect(page.locator('.snack-text')).toHaveText('Revoked tablet, and 1 device it paired.')
  // The focus the confirmation held goes on to the device before it, which stays.
  await expect(device(it, earlier?.id ?? '-').getByRole('button', { name: 'Revoke tablet' })).toBeFocused()
  await expect(device(it, tablet.id)).toHaveCount(0)
  await expect(device(it, laptop.id)).toHaveCount(0)
  const left = admitted()
  expect(left).toContain(c?.id)
  expect(left).not.toContain(tablet.id)
  expect(left).not.toContain(laptop.id)
  // The tablet's page hears it no longer may.
  await expect(there.locator('.notice')).toHaveText(
    'The computer no longer accepts this device: its credential was revoked or expired. Pair it again.',
  )
  await other.close()
})

test('forgets the computer once the device that paired this one is revoked from it', async ({ page }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const desk = await credential()
  const mine = await credentialBy(desk, 'phone')
  await page.addInitScript(
    (s) => {
      if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
    },
    [{ name: '', credential: mine }],
  )
  await page.goto('/')
  const it = (await computers(page)).first()
  await expect(it.locator('.device').first().locator('.label')).toHaveText('phone')
  await expect(it.locator('.device').first().locator('.tag')).toHaveText('this device')
  const pairer = device(it, desk.id)
  // Keep holds the focus as the confirmation opens; Escape keeps the device,
  // and gives the focus back to the way to revoke it.
  await pairer.getByRole('button', { name: /^Revoke/ }).click()
  await expect(pairer.locator('.confirm').getByRole('button', { name: 'Keep' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(pairer.locator('.confirm')).toHaveCount(0)
  await expect(pairer.getByRole('button', { name: /^Revoke/ })).toBeFocused()
  await pairer.getByRole('button', { name: /^Revoke/ }).click()
  await expect(pairer.locator('.confirm p')).toHaveText(
    `${desk.label} stops working at once, and so do the devices it paired: phone. This device was paired through it, so it goes too, and the page forgets localhost.`,
  )
  await pairer.locator('.confirm').getByRole('button', { name: 'Revoke' }).click()
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await expect(page.locator('.notice')).toHaveCount(0)
  expect(admitted()).not.toContain(desk.id)
  expect(admitted()).not.toContain(mine.id)
})

test('leaves the credentials to the terminal on a computer that does not manage them over HTTP', async ({ page }) => {
  const [c] = await paired(page)
  const asked: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname.startsWith('/v2/credentials') && asked.push(r.url()))
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      await route.fulfill({
        response: res,
        json: { ...doc, operations: (doc.operations ?? []).filter((o: string) => o !== 'credentials') },
      })
    },
  )
  await page.goto('/')
  const it = (await computers(page)).first()
  await expect(it).toContainText(`This device: ${c?.label} · ${c?.id}`)
  await expect(it.locator('.devices')).toHaveCount(0)
  await expect(it.getByRole('button', { name: 'Pair another device' })).toHaveCount(0)
  await it.getByRole('button', { name: 'Forget this computer' }).click()
  await expect(it.locator('.confirm')).toContainText(`tmag auth revoke ${c?.id}`)
  expect(asked).toEqual([])
})

test('says whether a computer sends alerts, and gives the lines that send them through ntfy to one topic', async ({
  page,
}) => {
  await paired(page, '', 'two')
  await copies(page)
  // The first computer says whether it sends alerts; the second says
  // nothing of them, as an older tmag.
  let notify: boolean | undefined = false
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { notify }),
  )
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    (route) => infoAs(route, { notify: undefined }),
  )
  await page.goto('/')
  const all = await computers(page)
  const first = all.first()
  const second = all.filter({ hasText: '/two/' })
  await first.getByText('Alerts off').click()
  const lines = (await first.locator('.alerts pre').textContent()) ?? ''
  const topic = /https:\/\/ntfy\.sh\/(\w+)'$/.exec(lines)?.[1] ?? ''
  expect(topic).toMatch(/^[0-9a-f]{32}$/)
  // Off may be either option missing: the lines set both, @tmag-alert to
  // what it names unless told otherwise.
  expect(lines).toBe(
    `set -g @tmag-alert blocked,finished\nset -g @tmag-notify 'curl -fsS -m 10 -H "Title: $TMAG_TITLE" -H "Click: ${origin}/#/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}" -d "$TMAG_MESSAGE" https://ntfy.sh/${topic}'`,
  )
  await expect(first.locator('.alerts')).toContainText(
    `Subscribe to ${topic} in the ntfy app, reload tmux's configuration, then run tmag notify to test.`,
  )
  await first.getByRole('button', { name: 'Copy the lines' }).click()
  await expect(page.locator('.snack-text')).toHaveText('Copied')
  expect(await copied(page)).toEqual([lines])
  // What the lines hold wraps: nothing on the screen scrolls sideways.
  for (const el of [page.locator('main.scroll'), first.locator('.alerts pre')])
    expect(await el.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)

  // Of the other computer, neither on nor off, its sessions in the link,
  // and the same topic: one subscription gets the alerts of both.
  await expect(second.locator('.alerts-row')).toContainText('Alerts')
  await expect(second).not.toContainText('Alerts on')
  await expect(second).not.toContainText('Alerts off')
  await second.locator('.alerts-row').click()
  await expect(second.locator('.alerts pre')).toContainText(
    `"Click: ${origin}/#/two/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}"`,
  )
  await expect(second.locator('.alerts pre')).toContainText(`https://ntfy.sh/${topic}'`)

  // One that sends them says so, claiming no more of which than it says;
  // the page opened again keeps the topic, which the browser keeps.
  notify = true
  await page.reload()
  await expect(first.locator('.alerts-title')).toHaveText('Alerts on')
  await expect(first.locator('.alerts-what')).toHaveText('They go out while you are away from the terminal.')
  await expect(first.locator('.alerts pre')).toHaveCount(0)
  await second.locator('.alerts-row').click()
  await expect(second.locator('.alerts pre')).toContainText(`https://ntfy.sh/${topic}'`)
  expect(await page.evaluate(() => localStorage.getItem('tmag.topic'))).toBe(topic)
})

test('pairs a first time with the computer that serves it, or with the one a link names', async ({ page }) => {
  await copies(page)
  await page.goto('/')
  const title = page.getByRole('heading', { name: 'Pair this device' })
  await expect(title).toBeVisible()
  // Nothing asks which computer: the one that serves the page is the one.
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  // The title starts on the keyline of what follows it.
  const at = async (l: Locator) => (await l.boundingBox())?.x ?? Number.NaN
  expect(Math.abs((await at(title)) - (await at(page.locator('.lead'))))).toBeLessThan(1)
  // The title stands on the bar's row, as the inbox's does.
  expect(await title.evaluate((e) => !!e.closest('.head-row'))).toBe(true)
  await page.getByRole('button', { name: 'Copy the command' }).click()
  expect(await copied(page)).toEqual(['tmag auth pair phone'])

  // A link to another computer names it, and opens what it names once paired.
  await page.goto(`/#/two/s/${ops.session}`)
  await expect(page.getByRole('checkbox')).toBeChecked()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.locator('header .name')).toHaveText('ops')
  await back(page)
  await expect(row(page, ops)).toBeVisible()
  await expect(row(page, api)).toHaveCount(0)
})

test("pairs a first time with another computer at the page's own address, once the person says the code is from one", async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  // The computer that serves the page refuses another's code, and says what it may be.
  await expect(page.getByRole('alert')).toHaveText(
    'That code is wrong, used or expired: get another. If another computer made it, name that computer.',
  )
  const elsewhere = page.getByRole('button', { name: 'A code from another computer?' })
  await elsewhere.click()
  await expect(elsewhere).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('checkbox')).toBeChecked()
  const name = page.getByRole('textbox', { name: 'Name' })
  await expect(name).toBeFocused()
  // The name's description is the path it makes, or what keeps it from being one.
  await name.fill('Mini Box')
  await expect(name).toHaveAccessibleDescription('A name is letters a to z, digits and -, at most 32.')
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(name).toBeFocused()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await name.fill('start')
  await expect(name).toHaveAccessibleDescription("The page's own links use start: choose another name.")
  await name.fill('Two')
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /two/')
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(row(page, ops)).toBeVisible()
  await expect(row(page, api)).toHaveCount(0)
})

test('shows the devices of a computer that stopped answering as last read, with nothing to do on them', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const [c] = await paired(page)
  const tablet = c && (await credentialBy(c, 'tablet'))
  await page.goto('/')
  const it = (await computers(page)).first()
  const revoke = device(it, tablet?.id ?? '-').getByRole('button', { name: 'Revoke tablet' })
  await expect(revoke).toBeEnabled()
  await it.getByRole('button', { name: 'Pair another device' }).click()
  await it.getByRole('textbox', { name: 'New device' }).fill('laptop')
  await revoke.click()
  const last = it.locator('.confirm').getByRole('button', { name: 'Revoke' })
  await expect(last).toBeEnabled()
  stopServe()
  await expect(it.locator('.devices')).toHaveClass(/stale/, { timeout: 20_000 })
  await expect(it.locator('.computer-state')).toContainText('Trying again…')
  await expect(last).toBeDisabled()
  await expect(it.getByRole('button', { name: 'Make a code' })).toBeDisabled()
  await it.locator('.confirm').getByRole('button', { name: 'Keep' }).click()
  await expect(revoke).toBeDisabled()
  await it.getByRole('button', { name: 'Cancel' }).click()
  await expect(it.getByRole('button', { name: 'Pair another device' })).toBeDisabled()
  startServe()
  await expect(it.locator('.devices')).not.toHaveClass(/stale/, { timeout: 20_000 })
  await expect(revoke).toBeEnabled()
  await expect(it.getByRole('button', { name: 'Pair another device' })).toBeEnabled()
})

test('says when a code to pair another device expired, and makes another', async ({ page }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  // The first code the computer makes here lasts three seconds.
  let soon = true
  await page.route(
    (url) => url.pathname === '/v2/credentials/pair',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      if (soon) doc.pairing.expires = new Date(Date.now() + 3000).toISOString()
      soon = false
      await route.fulfill({ response: res, json: doc })
    },
  )
  await page.goto('/')
  const it = (await computers(page)).first()
  await it.getByRole('button', { name: 'Pair another device' }).click()
  await it.getByRole('textbox', { name: 'New device' }).fill('tablet')
  await it.getByRole('button', { name: 'Make a code' }).click()
  await expect(it.locator('.invite .code')).toBeFocused()
  // As it expires, the focus the code held goes to the way to make
  // another, the one thing to do there.
  await expect(it.locator('.invite [role="status"]')).toHaveText('The code for tablet expired.', { timeout: 10_000 })
  const another = it.getByRole('button', { name: 'Make another' })
  await expect(another).toBeFocused()
  await expect(another).toHaveClass(/\bfilled\b/)
  await another.click()
  const label = it.getByRole('textbox', { name: 'New device' })
  await expect(label).toBeFocused()
  await expect(label).toHaveValue('tablet')
  await it.getByRole('button', { name: 'Make a code' }).click()
  await expect(it.locator('.invite .code')).toBeFocused()
  await page.waitForTimeout(1500)
  await expect(it.locator('.invite')).not.toContainText('expired')
  await it.getByRole('button', { name: 'Hide the code' }).click()
  await expect(it.getByRole('button', { name: 'Pair another device' })).toBeFocused()
})

test('says why it could not revoke this device as it forgets a computer, and forgets it anyway', async ({ page }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const [, second] = await paired(page, '', 'two')
  await page.route(
    (url) => url.pathname === '/two/v2/credentials/revoke',
    (route) =>
      route.fulfill({
        status: 503,
        json: { schema: 'tmag/http/v2', error: { code: 'authorization_unavailable', message: 'not now' } },
      }),
  )
  await page.goto('/')
  const all = await computers(page)
  const two = all.filter({ hasText: '/two/' })
  await two.getByRole('button', { name: 'Forget this computer' }).click()
  const confirm = two.locator('.confirm')
  await expect(confirm.getByRole('button', { name: 'Keep' })).toBeFocused()
  // The last step keeps the focus while it runs, and why it failed is said.
  await page.keyboard.press('Tab')
  await expect(confirm.getByRole('button', { name: 'Forget', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(confirm.getByRole('alert')).toHaveText('It did not revoke this device: not now.')
  const anyway = confirm.getByRole('button', { name: 'Forget anyway' })
  await expect(anyway).toBeFocused()
  await expect(confirm).toContainText(`tmag auth revoke ${second?.id}`)
  // Forgotten, the computer beside it takes the focus.
  await page.keyboard.press('Enter')
  await expect(page.locator('.computer')).toHaveCount(1)
  await expect(all.first().locator('.computer-name')).toBeFocused()
  // Its credential is the person's to revoke there.
  expect(admitted('two')).toContain(second?.id)
  person(`tmag auth revoke ${second?.id}`, 'two')
})

test('pairs another device with another computer at the address that adds one', async ({ page, browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page, 'two')
  await page.goto('/')
  // A device paired with it tells the other one where to go, and what to name it.
  const two = (await computers(page)).first()
  await two.getByRole('button', { name: 'Pair another device' }).click()
  await two.getByRole('textbox', { name: 'New device' }).fill('laptop')
  await two.getByRole('button', { name: 'Make a code' }).click()
  await expect(two.locator('.invite')).toContainText(
    `Open ${origin}/#/add on it, name the computer two, and enter the code.`,
  )
  const code = ((await two.locator('.invite .code').textContent()) ?? '').trim()
  // There, the address that adds a computer means another one.
  const other = await browser.newContext()
  const there = await other.newPage()
  await there.goto(`${origin}/#/add`)
  await expect(there.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await expect(there.getByRole('checkbox')).toBeChecked()
  await there.getByRole('textbox', { name: 'Name' }).fill('two')
  await there.getByRole('textbox', { name: 'Code' }).fill(code)
  await there.getByRole('button', { name: 'Pair' }).click()
  await expect(row(there, ops)).toBeVisible()
  await other.close()
  await expect(two.locator('.invite [role="status"]')).toHaveText('laptop is paired.')
  await two.getByRole('button', { name: 'Done' }).click()
  await expect(two.getByRole('button', { name: 'Pair another device' })).toBeFocused()
  // Beside another computer, adding one pairs the computer that serves the
  // page unless the person says it is another.
  await page.getByRole('link', { name: 'Add a computer' }).click()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
})

test('allows a permission, and the title counts what waits', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  const card = page.locator('.card')
  await expect(card.getByRole('heading')).toHaveText('Allow Bash?')
  await expect(card.locator('.asks pre').first()).toHaveText('date')
  await expect(page).toHaveTitle('(1) tmag')
  await card.getByRole('button', { name: 'Allow' }).click()
  await expect(card).toHaveCount(0)
  // What it did, in the words a row says it with, but the name the screen shows.
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Allowed')
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await expect(page).toHaveTitle('tmag')
})

test('marks its icon while something asks, and while a turn ended unseen, as the title counts them', async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  const icon = page.locator('link[rel=icon]')
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  await expect(icon).toHaveAttribute('href', '/favicon.svg')
  person(`tmag send ${web.session} 'ended unseen'`)
  await expect(row(page, web)).toHaveClass(/done/, { timeout: 15_000 })
  await expect(icon).toHaveAttribute('href', '/favicon-waiting.svg')
  person(`tmag send ${api.session} block`)
  await expect(row(page, api)).toHaveClass(/blocked/, { timeout: 15_000 })
  await expect(icon).toHaveAttribute('href', '/favicon-blocked.svg')
  await expect(page).toHaveTitle('(2) tmag')
  await row(page, api).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await idle(api)
  await expect(icon).toHaveAttribute('href', '/favicon-waiting.svg')
  for (const a of [web, api]) {
    await open(page, a)
    await expect(page.locator('.timeline')).toBeVisible()
  }
  await expect(icon).toHaveAttribute('href', '/favicon.svg')
  await expect(page).toHaveTitle('tmag')
  for (const href of ['/favicon-blocked.svg', '/favicon-waiting.svg']) {
    const res = await page.request.get(href)
    expect(res.ok()).toBe(true)
    expect(res.headers()['content-type']).toContain('image/svg+xml')
  }
})

test('keeps what is typed in a card while the watch reports other sessions, and denies with it', async ({ page }) => {
  const [c] = await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  // Deny opens a field for a reason, which takes the keyboard.
  await page.getByRole('button', { name: 'Deny…' }).click()
  const reason = page.getByRole('textbox', { name: 'Reason' })
  await expect(reason).toBeFocused()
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
  await page.getByRole('button', { name: 'Deny' }).click()
  await expect(page.locator('.card')).toHaveCount(0)
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Denied')
  await expect.poll(() => said(api).at(-1)).toBe('hook:deny:half a reason')
})

test('answers a question', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'ask')
  const card = page.locator('.card')
  await expect(card.locator('legend')).toHaveText('Pick a color')
  await card.getByRole('button', { name: 'Answer' }).click()
  await expect(card.getByRole('alert')).toHaveText('Answer each question.')
  await card.getByRole('button', { name: 'blue' }).click()
  await expect(card.getByRole('button', { name: 'blue' })).toHaveAttribute('aria-pressed', 'true')
  await card.getByRole('button', { name: 'Answer' }).click()
  await expect(card).toHaveCount(0)
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Answered: blue')
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow Pick a color=blue')
})

test('ends a row that opens elsewhere in a chevron at its right edge, and a word that shows more in one right after it', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  // What a permission's full input is unfolds under its words.
  const full = page.locator('.card .disclose')
  await expect(full).toHaveText('Full input')
  const word = (await chevron(full)).after
  expect(word).toBeGreaterThanOrEqual(2)
  expect(word).toBeLessThanOrEqual(8)
  expect(await turned(full)).toBe(false)
  await expect(page.locator('.card .fold')).toHaveCount(0)
  await full.click()
  await expect.poll(() => turned(full)).toBe(true)
  await expect(page.locator('.card .fold pre')).toContainText('"command": "date"')
  // Over its screen, what it asks is a row that opens its card.
  await page.getByRole('button', { name: 'Screen' }).click()
  const ask = page.getByRole('link', { name: 'Allow Bash?' })
  const asked = await chevron(ask)
  expect(asked.short).toBeLessThanOrEqual(1)
  expect(asked.after).toBeGreaterThan(16)
  await ask.click()
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  // So does the word that shows the ids of the devices.
  await page.goto('/#/settings')
  const ids = page.locator('.ids .disclose').first()
  if (serves('credentials')) {
    const after = (await chevron(ids)).after
    expect(after).toBeGreaterThanOrEqual(2)
    expect(after).toBeLessThanOrEqual(8)
    // Where the person asks for less motion, its chevron turns at once and
    // what it shows only fades in.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await ids.click()
    const still = await page
      .locator('.ids')
      .first()
      .evaluate((e) => ({
        turn: getComputedStyle(e.querySelector('.disclose .icon') as Element).transitionDuration,
        open: getComputedStyle(e.querySelector('.fold') as Element).animationName,
      }))
    expect(still).toEqual({ turn: '0s', open: 'fade-in' })
  }
})

// paragraphs is a reply of n paragraphs, each a few lines on a phone.
const paragraphs = (n: number, name: string) =>
  Array.from(
    { length: n },
    (_, i) =>
      `${name}, paragraph ${i}: the parser reads each token once, keeps its offset, and says where a bracket was left open.`,
  ).join('\n\n')

// readUp scrolls what scrolls up to its top a little at a time, as a
// finger does, by less than a card folding into a line would take from the
// dock, and gives where it got to and the heights the dock had on the way.
const readUp = (page: Page) =>
  page.locator('main.scroll').evaluate(async (e) => {
    e.dispatchEvent(new WheelEvent('wheel'))
    const dock = e.parentElement?.querySelector(':scope > .dock')
    const heights = new Set<number>()
    for (let i = 0; i < 600 && e.scrollTop > 0; i++) {
      e.scrollTop -= 80
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      heights.add(Math.round(dock?.getBoundingClientRect().height ?? 0))
    }
    return { top: e.scrollTop, heights: [...heights] }
  })

/** Whether what scrolls shows its end. */
const atEnd = (page: Page) =>
  page.locator('main.scroll').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 2)

test('ends the turns in what a session asks, which the person reads up from, the dock holding still', async ({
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
  // Its card ends the turns, in view, and the dock holds the box to prompt
  // alone.
  const card = page.locator('.timeline .card')
  await expect(card.getByRole('heading')).toHaveText('Allow Bash?')
  await expect(card).toBeInViewport()
  await expect(page.locator('.dock .card, .dock .ask-row')).toHaveCount(0)
  expect(await atEnd(page)).toBe(true)
  await expect(page.locator('.to-newest')).toHaveCount(0)
  // Read up a little at a time, the turns reach their top, and nothing at
  // the foot changes on the way.
  const { top, heights } = await readUp(page)
  expect(top).toBe(0)
  expect(heights).toHaveLength(1)
  await expect(page.locator('.timeline .older, .timeline .turn').first()).toBeInViewport()
  // Away from it, a pill says what it asks, and goes back to it.
  const back = page.locator('.to-newest')
  await expect(back).toHaveText('asks permission')
  await expect(back).toHaveCSS('background-color', 'rgb(216, 27, 96)')
  await back.click()
  await expect(card).toBeInViewport()
  await expect(back).toHaveCount(0)
  await card.getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('opens a session at the start of its last turn where that turn is longer than the room, else at the end', async ({
  page,
}, info) => {
  await paired(page)
  const long = `Write it long on ${info.project.name}`
  addTurn(api, { id: `p-long-${info.project.name}`, prompt: long, reply: paragraphs(30, 'long') })
  await open(page, api)
  // Its prompt shows right under the bar, and a way to the end over the foot.
  const first = page.locator('.turn').last().locator('.prompt').first()
  await expect(first).toHaveText(long)
  await expect(first).toBeInViewport()
  // WebKit scrolls by whole pixels, over a reply whose lines are not.
  const bar = await page.locator('.screen > .bar-top').boundingBox()
  const under = async () => ((await first.boundingBox())?.y ?? 0) - (bar?.y ?? 0) - (bar?.height ?? 0)
  await expect.poll(async () => Math.abs((await under()) - 8)).toBeLessThanOrEqual(1)
  expect(await atEnd(page)).toBe(false)
  const back = page.locator('.to-newest')
  await expect(back).toHaveText('')
  await expect(back).toHaveAccessibleName('Go to the end')
  expect(await fingered(back)).toBe(true)
  await back.click()
  await expect.poll(() => atEnd(page)).toBe(true)
  await expect(back).toHaveCount(0)
  // A short last turn shows at the end, under what came before it.
  addTurn(api, { id: `p-short-${info.project.name}`, prompt: `And short on ${info.project.name}`, reply: 'Done.' })
  await page.reload()
  await expect(page.locator('.turn').last().locator('.reply')).toHaveText('Done.')
  await expect.poll(() => atEnd(page)).toBe(true)
  await expect(page.locator('.to-newest')).toHaveCount(0)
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
  const reply = page.locator('.turn').last().locator('.reply')
  await expect(reply).toContainText('keys 19, paragraph 1')
  await expect.poll(() => atEnd(page)).toBe(true)
  // The keyboard opens under the end of the reply the person answers, which
  // stays in view though the turn no longer fits what is left of the room.
  // A browser may lay out a new size a few frames after it is set: each step
  // waits for the room to have it.
  const size = page.viewportSize() ?? { width: 390, height: 844 }
  const box = page.getByRole('textbox', { name: 'Message' })
  const scroll = page.locator('main.scroll')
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

test('opens the card of what a session asks from a row over its screen and its changes', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(page.locator('.timeline .card')).toHaveCount(1)
  for (const tab of serves('changes') ? ['Screen', 'Changes'] : ['Screen']) {
    await page.getByRole('button', { name: tab }).click()
    // One line in the dock, whatever is shown above it.
    const row = page.locator('.dock .ask-row')
    await expect(row).toHaveText('Allow Bash?')
    expect((await row.boundingBox())?.height).toBe(44)
    await expect(page.locator('.dock .card')).toHaveCount(0)
    await row.click()
    await expect(page.getByRole('button', { name: 'Turns' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.timeline .card.focus')).toBeInViewport()
    await expect(page.locator('.dock .ask-row')).toHaveCount(0)
  }
  await page.locator('.card.focus').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  // Answered here, it is not a request the link names that is no longer open.
  await expect(page.locator('.card.muted')).toHaveCount(0)
})

test('stops a turn, and shows the screen of its pane', async ({ page }) => {
  await paired(page)
  await open(page, api)
  // A turn that runs until it is stopped, whatever the time a step takes.
  await prompt(page, 'sleep on a long task')
  await expect(page.locator('.running .word')).toHaveText('working')
  await expect(page.locator('.running .running-time')).toHaveText(/ · \d+s$/)
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('interrupted')
  await expect(page.locator('.turn').last().locator('.no-reply')).toHaveText('Stopped')

  await page.getByRole('button', { name: 'Screen' }).click()
  await expect(page.locator('pre.terminal')).toContainText('ready')
  await page.getByRole('button', { name: 'Turns' }).click()
  await expect(page.locator('.timeline')).toBeVisible()
})

test('moves only in the running line while an agent works, not in the list of what works beside it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await paired(page)
  await open(page, api)
  await prompt(page, 'sleep while the list beside it holds still')
  await expect(page.locator('.running .word')).toHaveText('working')
  await expect(row(page, api)).toHaveClass(/working/)
  await expect(page.locator('.running .dots')).toBeVisible()
  await expect(page.locator('.dots')).toHaveCount(1)
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.locator('.running')).toHaveCount(0)
})

test('says what a working agent works on, as its title says', async ({ page }) => {
  test.skip(!titles(), 'tmag reads the title with the screen after 0.8.0')
  await paired(page, '', 'two')
  await page.goto(`/#/two/s/${ops.session}`)
  await prompt(page, 'sleep while the parser is rewritten')
  // The agent titles its pane after the prompt, which no event reports:
  // the page reads it with the screen, past its glyph.
  const pane = paneOf(ops)
  const titled = () => tmuxOn('two', 'display-message', '-p', '-t', pane.id, '#{pane_title}').trim()
  await expect.poll(titled).toMatch(/^✳ (?!Claude Code$)/)
  await expect(page.locator('.running .word')).toHaveText(titled().replace(/^✳ /, ''))
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.locator('.running')).toHaveCount(0)
})

test("says in a line what a working agent does, with none of its screen's rows, and opens its screen from there", async ({
  page,
}) => {
  test.skip(!fakes('sleep'), 'the fake agent holds a turn on sleep after 0.7.0')
  await paired(page)
  await open(page, api)
  await prompt(page, 'sleep while its line is read')
  const line = page.locator('.timeline > .running a.running-line')
  await expect(line.locator('.word')).toHaveText('working')
  // One line: the rows at the foot of an agent's screen are its own box
  // to prompt, which tells nothing of what it does.
  const text = line.locator('.running-text')
  expect(await text.evaluate((e) => e.getBoundingClientRect().height)).toBe(
    await text.evaluate((e) => Number.parseFloat(getComputedStyle(e).lineHeight)),
  )
  await expect(page.locator('.timeline .terminal')).toHaveCount(0)
  // A row that opens its screen ends in a chevron at its right edge.
  expect((await chevron(line)).short).toBeLessThanOrEqual(1)
  await line.click()
  await expect(page.getByRole('button', { name: 'Screen' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('pre.terminal')).toBeVisible()
  await page.getByRole('button', { name: 'Turns' }).click()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.locator('.running')).toHaveCount(0)
})

test('keeps the screen current while it shows', async ({ page }, info) => {
  await paired(page)
  await open(page, docs)
  await page.getByRole('button', { name: 'Screen' }).click()
  await expect(page.locator('pre.terminal')).toContainText('ready')
  // The agent writes to its terminal, which no event reports.
  const tty = tmux('display-message', '-p', '-t', `main:${docs.name}`, '#{pane_tty}').trim()
  appendFileSync(tty, `\r\nstill thinking on ${info.project.name}\r\n`)
  await expect(page.locator('pre.terminal')).toContainText(`still thinking on ${info.project.name}`)
})

test('reads a screen every two seconds while its window has the focus, every six without it, and at once as it gets it back', async ({
  page,
}) => {
  // Whether the window has the focus, as the test says: a browser under test
  // keeps it on its page.
  await page.addInitScript(() => {
    let focused = true
    Object.defineProperty(document, 'hasFocus', { value: () => focused })
    addEventListener('test-focus', (e) => {
      focused = (e as CustomEvent<boolean>).detail
      dispatchEvent(new Event(focused ? 'focus' : 'blur'))
    })
  })
  const focus = (on: boolean) => page.evaluate((on) => dispatchEvent(new CustomEvent('test-focus', { detail: on })), on)
  const reads: number[] = []
  page.on('request', (r) => new URL(r.url()).searchParams.has('lines') && reads.push(Date.now()))
  await paired(page)
  await page.goto(`/#/s/${docs.session}/screen`)
  await expect(page.locator('pre.terminal')).toContainText('ready')
  await expect.poll(() => reads.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(3)
  const gaps = (from: number) =>
    reads
      .slice(from)
      .map((t, i, all) => t - (all[i - 1] ?? t))
      .slice(1)
  expect(Math.max(...gaps(0))).toBeLessThan(3_000)
  await focus(false)
  const unfocused = reads.length
  await page.waitForTimeout(6_500)
  // The read due as the focus left waits until the one before is six seconds old.
  expect(reads.length - unfocused).toBeLessThanOrEqual(1)
  // One due as the focus comes back is made at once.
  await expect.poll(() => Date.now() - (reads.at(-1) ?? 0)).toBeGreaterThan(2_500)
  const before = reads.length
  await focus(true)
  await expect.poll(() => reads.length, { timeout: 1_000 }).toBeGreaterThan(before)
})

test('shows a short screen at the top of its window, and follows the end of a long one, over the keys', async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '1b000000-0000-7000-8000-00000000001b'
  const short = await another('short', session)
  try {
    // A pane far taller than the room a phone has for it.
    tmux('resize-window', '-t', 'main:short', '-x', '60', '-y', '80')
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const terminal = page.locator('pre.terminal')
    await expect(terminal).toContainText('ready')
    await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeVisible()
    // Where a line of the screen is, against the bar over it and the keys under it.
    const line = (which: 'first' | 'last') =>
      page.evaluate((which) => {
        const range = document.createRange()
        range.selectNodeContents(document.querySelector('pre.terminal .rows') as Element)
        const lines = [...range.getClientRects()].filter((r) => r.width > 0)
        const at = (which === 'first' ? lines[0] : lines.at(-1)) as DOMRect
        const bar = (document.querySelector('.screen > .bar-top') as Element).getBoundingClientRect()
        const dock = (document.querySelector('.screen > .dock') as Element).getBoundingClientRect()
        return at.top >= bar.bottom && at.bottom <= dock.top
      }, which)
    // Its screen holds a few rows.
    await expect.poll(() => line('first')).toBe(true)
    const tty = tmux('display-message', '-p', '-t', 'main:short', '#{pane_tty}').trim()
    appendFileSync(tty, `\r\n${Array.from({ length: 80 }, (_, i) => `row ${i}`).join('\r\n')}\r\nthe last row\r\n`)
    await expect(terminal).toContainText('the last row')
    await expect.poll(() => line('last')).toBe(true)
    // Taking a keyboard's keys, from one or a click, it stays at its end.
    await page.keyboard.press('i')
    await expect(terminal).toBeFocused()
    expect(await line('last')).toBe(true)
    await page.keyboard.press('Shift+Escape')
    await terminal.click()
    await expect(terminal).toBeFocused()
    expect(await line('last')).toBe(true)
  } finally {
    short.stop()
  }
})

test("fits a pane's columns to the room inside its window's margins", async ({ page }) => {
  test.skip(!titles(), 'tmag says how wide a pane is after 0.8.0')
  const session = '1a000000-0000-7000-8000-00000000001a'
  const fitted = await another('fitted', session)
  try {
    // Columns a phone fits at a size between the smallest and the largest.
    tmux('resize-window', '-t', 'main:fitted', '-x', '60', '-y', '20')
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    await expect(page.locator('pre.terminal')).toContainText('ready')
    await expect(page.locator('.terminal-note')).toHaveCount(0)
    // How far the pane's columns run past the room inside the window's padding.
    const past = () =>
      page.evaluate(() => {
        const pre = document.querySelector('pre.terminal') as HTMLElement
        const rows = (pre.querySelector('.rows') as HTMLElement).getBoundingClientRect()
        return rows.right - (pre.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(pre).paddingRight))
      })
    await expect.poll(past).toBeLessThanOrEqual(0.5)
  } finally {
    fitted.stop()
  }
})

test("shows a screen's colours, underlines and strikethrough as its escapes name them, light and dark", async ({
  page,
}) => {
  test.skip(!serves('keys'), "tmag reads a screen's colours after 0.7.0")
  const session = '1c000000-0000-7000-8000-00000000001c'
  const styled = await another('styled', session)
  try {
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const terminal = page.locator('pre.terminal')
    await expect(terminal).toContainText('ready')
    // The agent styles words as modern TUIs do, with subparameters joined
    // by colons (a curly underline, an underline's colour, a true colour
    // in a colour space), which tmux keeps or rewrites as it reads the
    // screen.
    const tty = tmux('display-message', '-p', '-t', 'main:styled', '#{pane_tty}').trim()
    appendFileSync(
      tty,
      '\r\n\x1b[38:2::255:128:0mtrue\x1b[0m \x1b[4:3mcurly\x1b[4:0m \x1b[1;4;58:2::255:0:0mcoloured\x1b[0m ' +
        '\x1b[9mstruck\x1b[29m plain \x1b[4;9mboth\x1b[0m\r\n',
    )
    await expect(terminal).toContainText('true curly coloured struck plain both')
    const look = (word: string) =>
      terminal.locator('span', { hasText: new RegExp(`^${word}$`) }).evaluate((e) => {
        const s = getComputedStyle(e)
        return {
          color: s.color,
          line: s.textDecorationLine,
          style: s.fontStyle,
          weight: s.fontWeight,
          opacity: s.opacity,
        }
      })
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      const fg = await terminal.evaluate((e) => getComputedStyle(e).color)
      const plain = { color: fg, line: 'none', style: 'normal', weight: '400', opacity: '1' }
      expect(await look('true')).toEqual({ ...plain, color: 'rgb(255, 128, 0)' })
      expect(await look('curly')).toEqual({ ...plain, line: 'underline' })
      expect(await look('coloured')).toEqual({ ...plain, line: 'underline', weight: '600' })
      expect(await look('struck')).toEqual({ ...plain, line: 'line-through' })
      expect(await look('both')).toEqual({ ...plain, line: 'underline line-through' })
      await expect(terminal.locator('span', { hasText: 'plain' })).toHaveCount(0)
    }
  } finally {
    styled.stop()
  }
})

test('lays both rows of keys on one grid, each key over the one under it, on the keylines of the line, the rows and the tabs', async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await page.goto(`/#/s/${api.session}/screen`)
  await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeVisible()
  // The rows, the line and the keys start on the keyline of the tabs over
  // them, and the line and the keys end on the other.
  const [tabs, term, line, keys] = await Promise.all(
    ['.tabs', 'pre.terminal', '.keyline .line', '.keybar .keys'].map((s) => page.locator(s).boundingBox()),
  )
  const end = (b: typeof tabs) => (b?.x ?? 0) + (b?.width ?? 0)
  for (const box of [term, line, keys]) expect(Math.abs((box?.x ?? 0) - (tabs?.x ?? -1))).toBeLessThan(0.5)
  for (const box of [line, keys]) expect(Math.abs(end(box) - end(tabs))).toBeLessThan(0.5)
  const rows = await page.locator('.keybar .key-row').evaluateAll((all) =>
    all.map((row) =>
      [...row.querySelectorAll('.key')].map((k) => {
        const r = k.getBoundingClientRect()
        return { name: k.getAttribute('aria-label'), left: r.left, right: r.right }
      }),
    ),
  )
  const [first = [], second = []] = rows
  expect(first.map((k) => k.name)).toEqual(['Escape', 'Tab', 'Left', 'Up', 'Down', 'Right', 'Backspace', 'Enter'])
  expect(second.map((k) => k.name)).toEqual(['y', 'n', '1', '2', '3', 'Space', 'Shift-Tab', 'Control-C'])
  for (const [i, k] of first.entries()) {
    expect(Math.abs(k.left - (second[i]?.left ?? Number.NaN))).toBeLessThan(0.5)
    expect(Math.abs(k.right - (second[i]?.right ?? Number.NaN))).toBeLessThan(0.5)
  }
  // Narrower than a finger on a phone, the keys share the room between
  // them: a press anywhere between two keys, side by side or one over the
  // other, presses one of them.
  const lost = await page.locator('.keybar .keys').evaluate((keys) => {
    const all = [...keys.querySelectorAll('.key')]
    const at = (x: number, y: number) => all.find((k) => k.contains(document.elementFromPoint(x, y)))
    const missed: string[] = []
    for (const row of keys.querySelectorAll('.key-row')) {
      const caps = [...row.querySelectorAll('.key')].map((k) => k.getBoundingClientRect())
      for (const [i, a] of caps.slice(0, -1).entries()) {
        const b = caps[i + 1] as DOMRect
        if (!at((a.right + b.left) / 2, a.top + a.height / 2)) missed.push(`between ${i} and ${i + 1}`)
      }
    }
    const [over, under] = [...keys.querySelectorAll('.key-row')].map((r) => r.getBoundingClientRect())
    for (const k of keys.querySelector('.key-row')?.querySelectorAll('.key') ?? []) {
      const r = k.getBoundingClientRect()
      if (!at(r.left + r.width / 2, ((over?.bottom ?? 0) + (under?.top ?? 0)) / 2)) missed.push(`under ${k.ariaLabel}`)
    }
    return missed
  })
  expect(lost).toEqual([])
})

test('says in its own words why tmag refused a prompt, and keeps the prompt', async ({ page }) => {
  await paired(page)
  await open(page, web)
  // A turn that runs until it is ended, whatever the time a step takes.
  await prompt(page, 'sleep on a long task')
  await expect.poll(() => session(web)?.state).toBe('working')
  // Codex in a terminal takes a prompt only while it is idle.
  await prompt(page, 'meanwhile')
  await expect(page.locator('.snackbar .snack-text')).toHaveText(
    'Not sent: Codex in a terminal takes no prompt while it works. Send it once it is idle.',
  )
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('meanwhile')
  tmux('send-keys', '-t', paneOf(web).id, '/end', 'Enter')
})

test('says when tmag serve is gone, and picks up where it was when it is back', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await expect(page.locator('.turn').first()).toBeVisible()
  stopServe()
  await expect(page.locator('.bar-top .strip')).toContainText('Trying again…')
  startServe()
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
  await prompt(page, 'after the restart')
  await expect(page.locator('.reply').last()).toHaveText('answered: after the restart', { timeout: 15_000 })
})

test('says when tmag on the computer is older than the page needs', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.6.0', operations: undefined }),
  )
  await page.goto('/')
  await expect(page.locator('.row').first()).toBeVisible()
  await expect(page.locator('.bar-top .strip')).toHaveText(
    'tmag 0.6.0 on the computer is older than this page needs. Update it to 0.7.0 or later.',
  )
})

test('asks to pair again once the credential is revoked', async ({ page }) => {
  const [c] = await paired(page)
  await page.goto('/')
  await expect(page.locator('.row').first()).toBeVisible()
  person(`tmag auth revoke ${c?.id}`)
  await expect(page.locator('.notice')).toHaveText(
    'The computer no longer accepts this device: its credential was revoked or expired. Pair it again.',
  )
})

test('tells how to let tmag serve accept an address it refuses', async ({ page }) => {
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    `tmag serve does not accept this page's address. On the computer, set -g @tmag-serve '--host 127.0.0.1:${port} --origin http://127.0.0.1:${port}' and restart serve.`,
  )
})

test('works with several computers as one inbox, each by a credential of its own', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  await expect(row(page, ops)).toHaveCount(0)

  await computers(page)
  await page.getByRole('link', { name: 'Add a computer' }).click()
  // Beside the computer that serves the page, it can only be another,
  // named by the path the page reaches it at.
  await expect(page.getByRole('heading', { name: 'Add a computer' })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  const name = page.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /name/')
  await name.fill('Two')
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /two/')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  // Paired, it goes back to the computers, and they to the inbox.
  await expect(page.locator('.computer')).toHaveCount(2)
  await back(page)
  // Each project says the computer it is on.
  await expect(page.getByRole('region', { name: 'ops' }).locator('.project-head .on')).toHaveText('two')
  await expect(page.getByRole('region', { name: 'api' }).locator('.project-head .on')).toHaveText('localhost')

  await tap(page, ops)
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await prompt(page, 'from the other computer')
  await expect(page.locator('.reply').last()).toHaveText('answered: from the other computer', { timeout: 15_000 })
  expect(said(ops)).toContain('from the other computer')

  // The first computer at a second address is the same computer.
  const before = serves('credentials') ? admitted() : []
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  if (serves('credentials')) {
    // The page revokes the credential it just made there.
    await expect(page.getByRole('alert')).toHaveText('That is localhost, which the page already works with.')
    await expect.poll(() => admitted()).toEqual(before)
  } else {
    await expect(page.getByRole('alert')).toContainText(
      'That is localhost, which the page already works with. On it, revoke the credential just made: tmag auth revoke ',
    )
  }

  await page.goto('/')
  const two = (await computers(page)).filter({ hasText: '/two/' })
  await two.getByRole('button', { name: 'Forget this computer' }).click()
  await two.getByRole('button', { name: 'Forget', exact: true }).click()
  await expect(page.locator('.computer')).toHaveCount(1)
  await back(page)
  await expect(row(page, ops)).toHaveCount(0)
  await expect(row(page, api)).toBeVisible()
})

test('marks a turn that ended unseen until the session is opened', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  const apiRow = row(page, api)
  await expect(apiRow).toBeVisible()
  await expect(apiRow).not.toHaveClass(/done/)
  person(`tmag send ${api.session} 'done while away'`)
  await expect(apiRow).toHaveClass(/done/, { timeout: 15_000 })
  await expect(apiRow.locator('.meta')).toContainText('Claude Code · done')
  await expect(page).toHaveTitle('(1) tmag')
  await apiRow.click()
  await expect(page.locator('.reply').last()).toHaveText('answered: done while away')
  await back(page)
  await expect(apiRow).not.toHaveClass(/done/)
  await expect(page).toHaveTitle('tmag')
  await page.reload()
  await expect(apiRow).toBeVisible()
  await expect(apiRow).not.toHaveClass(/done/)
})

test('shows whom an agent works for and whom it waits on', async ({ page }) => {
  test.skip(!serves('start'), 'tmag records asks where it starts agents, after 0.7.0')
  await paired(page)
  await open(page, web)
  tmux('send-keys', '-t', `main:${api.name}`, `tmag send ${web.session} --reply review the parser`, 'Enter')
  const ties = page.locator('header .ties')
  await expect(ties.getByRole('link')).toHaveText('owes a reply to api', { timeout: 15_000 })
  await ties.getByRole('link').click()
  await expect(page.locator('header .name')).toHaveText('api')
  await expect(ties.getByRole('link')).toHaveText('asked web')
  // Back goes to the session it came from, and from there to the inbox.
  await back(page)
  await expect(page.locator('header .name')).toHaveText('web')
  await back(page)
  await expect(row(page, web).locator('.meta')).toContainText('owes a reply to api')
  await idle(web)
  tmux('send-keys', '-t', `main:${web.name}`, `tmag reply ${api.session} done`, 'Enter')
  await expect(row(page, web).locator('.meta')).not.toContainText('owes', {
    timeout: 15_000,
  })
})

// runsAs answers a read of what a computer's sessions run with what change
// makes of each, given when tmag read them, read later by later ms.
async function runsAs(
  page: Page,
  change: (s: Record<string, unknown>, at: number) => Record<string, unknown>,
  later = 0,
) {
  await page.route(
    (url) => url.pathname === '/v2/list' && url.searchParams.get('calls') === '1',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      const at = Date.parse(doc.at)
      await route.fulfill({
        response: res,
        json: {
          ...doc,
          at: new Date(at + later).toISOString(),
          sessions: doc.sessions.map((s: Record<string, unknown>) => change(s, at)),
        },
      })
    },
  )
}

const ago = (at: number, ms: number) => new Date(at - ms).toISOString()

test('leaves a turn that answered an agent to that agent, and counts the turn of the one that asked', async ({
  page,
}) => {
  test.skip(!fresh() || !fakes('sleep'), 'tmag says which turn answered an agent after 0.8.0')
  await paired(page)
  await page.goto('/')
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  // api asks web, and waits in its own tool for the answer web's turn ends with.
  tmux('send-keys', '-t', `main:${api.name}`, `tmag send ${web.session} --wait -- sleep on a review`, 'Enter')
  await expect(row(page, web)).toHaveClass(/working/, { timeout: 15_000 })
  await expect(row(page, web).locator('.meta')).toContainText('working for api')
  await expect(row(page, api).locator('.meta')).toContainText('waits for web')
  tmux('send-keys', '-t', `main:${web.name}`, '/end', 'Enter')
  // web's turn answered api: it waits on api, not on the person; api's own
  // turn, which the person typed, waits on them once it ends.
  await expect(row(page, web).locator('.meta')).toContainText('answered api', { timeout: 15_000 })
  const waits = page.getByRole('region', { name: 'Needs you' })
  await expect(waits.locator(row(page, api))).toHaveCount(1, { timeout: 15_000 })
  await expect(waits.locator(row(page, web))).toHaveCount(0)
  await expect(page).toHaveTitle('(1) tmag')
  await page.reload()
  await expect(row(page, web).locator('.meta')).toContainText('answered api')
  await expect(waits.locator(row(page, web))).toHaveCount(0)
  await expect(page).toHaveTitle('(1) tmag')
  await tap(page, api)
  await expect(page.locator('header .name')).toHaveText('api')
  await back(page)
  await expect(page).toHaveTitle('tmag')
})

test('marks a turn that ended seen from its row, which keeps it so across a reload', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  person(`tmag send ${web.session} 'seen from the list'`)
  const it = row(page, web)
  await expect(it).toHaveClass(/done/, { timeout: 15_000 })
  await expect(it.locator('.said')).toHaveText('answered: seen from the list')
  await expect(page).toHaveTitle('(1) tmag')
  await it.getByRole('button', { name: 'Seen' }).click()
  await expect(it).not.toHaveClass(/done/)
  await expect(it.getByRole('button', { name: 'Seen' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Needs you' })).toHaveCount(0)
  await expect(page).toHaveTitle('tmag')
  await page.reload()
  await expect(row(page, web)).toBeVisible()
  await expect(row(page, web)).not.toHaveClass(/done/)
  await expect(page).toHaveTitle('tmag')
})

test('says the tool a working agent has run for a minute or more, in the list and in its running line', async ({
  page,
}) => {
  test.skip(!fresh() || !fakes('sleep'), 'tmag lists what sessions run after 0.8.0')
  // What tmag reads of docs says it has run its tests for two minutes.
  await runsAs(page, (s, at) =>
    s.id === docs.session ? { ...s, calls: [{ tool: 'Bash', since: ago(at, 2 * 60_000) }] } : s,
  )
  await paired(page)
  await page.goto('/')
  person(`tmag send ${docs.session} 'sleep while its tests run'`)
  await expect(row(page, docs).locator('.meta .step')).toHaveText('Bash 2m', { timeout: 20_000 })
  await expect(row(page, docs).locator('.meta')).toHaveText('working · Bash 2m')
  await tap(page, docs)
  await expect(page.locator('.running .running-step')).toHaveText(' · Bash 2m')
  tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  await expect(page.locator('.running')).toHaveCount(0, { timeout: 15_000 })
})

test('says, as a guess it counts not, that a working agent tmag has heard nothing from for long is quiet', async ({
  page,
}) => {
  test.skip(!fresh() || !fakes('sleep'), 'tmag lists what sessions run after 0.8.0')
  // tmag reads what docs runs seven minutes and a half after it last heard
  // from it, by the watch or by the read, and no tool runs.
  await runsAs(page, (s) => (s.id === docs.session ? { ...s, calls: [] } : s), 7.5 * 60_000)
  await paired(page)
  await page.goto('/')
  person(`tmag send ${docs.session} 'sleep without a word'`)
  const quiet = row(page, docs).locator('.meta .step.quiet')
  await expect(quiet).toHaveText('quiet 7m', { timeout: 20_000 })
  // Muted, as a guess: never in the ink of what waits on the person, and not counted.
  const ink = (l: Locator) => l.evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).fontStyle])
  expect(await ink(quiet)).toEqual(['rgb(158, 158, 158)', 'italic'])
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  await expect(page).toHaveTitle('tmag')
  await tap(page, docs)
  await expect(page.locator('.running-quiet')).toHaveText(
    'tmag has heard nothing from it for 7 minutes and no tool runs. It may be thinking, or asking something on its screen that tmag cannot see.',
  )
  tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  await expect(page.locator('.running')).toHaveCount(0, { timeout: 15_000 })
})

test('lists a worktree an agent left in a busy repository, with what it changed there and did not commit', async ({
  page,
}) => {
  test.skip(
    !fresh() || !serves('dirs') || !serves('start') || !fakes('quit'),
    "tmag reads a directory's changes after 0.8.0",
  )
  const repo = join(process.env.TMAG_E2E_DIR ?? '', 'work', 'lab')
  mkdirSync(repo, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  const sessions = ['0e000000-0000-7000-8000-00000000000e', '1e000000-0000-7000-8000-00000000001e']
  let busy: Awaited<ReturnType<typeof another>> | undefined
  try {
    git('init', '-q', '-b', 'main')
    writeFileSync(join(repo, '.gitignore'), '.worktrees/\n')
    writeFileSync(join(repo, 'parse.go'), 'package parse\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    git('worktree', 'add', '-q', '.worktrees/old', '-b', 'old')
    const old = realpathSync(join(repo, '.worktrees', 'old'))
    // An agent worked in the worktree and quit, leaving a file it changed
    // and one it never added; another works in the repository's main worktree.
    const left = await another('lab-old', sessions[0] as string, {}, old)
    tmux('send-keys', '-t', 'main:lab-old', '/quit', 'Enter')
    await expect.poll(left.state, { timeout: 15_000 }).toBeUndefined()
    busy = await another('lab-main', sessions[1] as string, {}, realpathSync(repo))
    writeFileSync(join(old, 'parse.go'), 'package parse\n\nfunc Parse() {}\n')
    writeFileSync(join(old, 'notes.md'), 'todo\n')
    await paired(page)
    await page.goto('/')
    await expect(page.getByRole('region', { name: 'lab' })).toBeVisible()
    const place = page
      .getByRole('region', { name: 'Recent' })
      .getByRole('link', { name: /^lab: new agent in .*\/old, old, 1 changed file not committed$/ })
    await expect(place).toBeVisible({ timeout: 15_000 })
    await expect(place.locator('.folder-note')).toHaveText('1 changed file not committed')
    await expect(place.locator('.when')).toHaveText(/^(now|\dm ago)$/)
    // Agents come back to it, with the page open: one commits what was
    // left, the next leaves more; each time it is left, the row says what
    // that agent left.
    const row = page
      .getByRole('region', { name: 'Recent' })
      .getByRole('link', { name: /^lab: new agent in .*\/old, old/ })
    const visit = async (sid: string, work: () => void) => {
      const again = await another('lab-old', sid, {}, old)
      await expect(row).toHaveCount(0, { timeout: 15_000 })
      work()
      tmux('send-keys', '-t', 'main:lab-old', '/quit', 'Enter')
      await expect.poll(again.state, { timeout: 15_000 }).toBeUndefined()
    }
    await visit('2e000000-0000-7000-8000-00000000002e', () =>
      execFileSync(
        'git',
        ['-C', old, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'parse'],
        {
          stdio: 'ignore',
        },
      ),
    )
    await expect(row).toBeVisible({ timeout: 15_000 })
    await expect(row.locator('.folder-note')).toHaveCount(0)
    await visit('3e000000-0000-7000-8000-00000000003e', () =>
      writeFileSync(join(old, 'parse.go'), 'package parse\n\nfunc Parse() {}\n\nfunc Again() {}\n'),
    )
    await expect(row.locator('.folder-note')).toHaveText('1 changed file not committed', { timeout: 15_000 })
    await place.click()
    await expect(page.getByRole('heading', { name: 'New agent' })).toBeVisible()
    await expect(picked(page)).toContainText(old)
  } finally {
    busy?.stop()
    rmSync(repo, { recursive: true, force: true })
  }
})

test('puts a session an agent started right after it, named by the window the start named', async ({ page }) => {
  test.skip(!fresh() || !serves('start'), 'tmag records who started a session after 0.8.0')
  const sid = '0d100000-0000-7000-8000-00000000001d'
  const started = startable({ FAKE_SESSION: sid, FAKE_HOOKS: '1' })
  try {
    await paired(page)
    await page.goto('/')
    tmux('send-keys', '-t', `main:${api.name}`, `tmag start claude --dir ${session(api)?.cwd} --name reviewer`, 'Enter')
    const reviewer = page.locator('li.row', { has: page.locator(`a[href$="s/${sid}"]`) })
    await expect(reviewer).toHaveClass(/inset/, { timeout: 20_000 })
    await expect(reviewer.locator('.name')).toHaveText('reviewer')
    await expect(reviewer.locator('.meta')).toContainText('Claude Code')
    // Right after the session that started it, in its project.
    const links = page.getByRole('region', { name: 'api' }).locator('li.row .row-link')
    await expect(links).toHaveCount(2)
    await expect(links.nth(0)).toHaveAttribute('href', new RegExp(`s/${api.session}$`))
    await expect(links.nth(1)).toHaveAttribute('href', new RegExp(`s/${sid}$`))
    await reviewer.locator('.row-link').click()
    await expect(page.locator('header .name')).toHaveText('reviewer')
    await expect(page.locator('header .ties').getByRole('link')).toHaveText(/^started by /)
  } finally {
    started.stop()
  }
})

test('names a session by the window the person named, and its agent beside', async ({ page }) => {
  test.skip(!fresh(), "tmag names a pane's window after 0.8.0")
  await paired(page)
  await page.goto('/')
  tmux('rename-window', '-t', `main:${web.name}`, 'reviewer-1')
  try {
    await expect(row(page, web).locator('.name')).toHaveText('reviewer-1', { timeout: 15_000 })
    await expect(row(page, web).locator('.meta')).toHaveText(/^Codex/)
    // Among what waits on the person, its project says where it runs.
    person(`tmag send ${web.session} 'ended under its name'`)
    await expect(row(page, web)).toHaveClass(/done/, { timeout: 15_000 })
    await expect(row(page, web).locator('.name')).toHaveText('reviewer-1')
    await expect(row(page, web).locator('.meta')).toHaveText(/^web · Codex · done/)
    await row(page, web).getByRole('button', { name: 'Seen' }).click()
  } finally {
    tmux('rename-window', '-t', 'main:reviewer-1', web.name)
  }
  await expect(row(page, web).locator('.name')).toHaveText('Codex', { timeout: 15_000 })
})

test('shows a session in tmux from the bar of a wide screen, or with g, where a terminal is attached, and on no phone', async ({
  page,
}) => {
  test.skip(!serves('jump'), 'tmag shows a pane in tmux from a page after 0.8.0')
  await paired(page)
  await open(page, api)
  const show = page.getByRole('button', { name: 'Show in tmux' })
  await expect(page.locator('.timeline')).toBeVisible()
  await expect(show).toHaveCount(0)
  await page.keyboard.press('g')
  await expect(page.locator('.snackbar .snack-text')).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 800 })
  // Its bar shows it in tmux, which its menu then leaves out.
  await page.getByRole('button', { name: 'More' }).click()
  await expect(page.getByRole('menuitem', { name: 'Show in tmux' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  // No terminal is attached to the computer's tmux: nothing shows it.
  await show.click()
  await expect(page.locator('.snackbar .snack-text')).toHaveText(
    'Not shown: no terminal is attached to tmux there, or its pane closed.',
  )
  const detach = attach()
  try {
    await expect.poll(() => tmux('list-clients', '-F', '#{client_name}').trim()).not.toBe('')
    await show.click()
    await expect(page.locator('.snackbar .snack-text')).toHaveText('Shown in tmux')
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(api).id)
    // g shows the one the page shows, a pane's too, from its bar alike.
    tmux('select-window', '-t', `main:${web.name}`)
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(web).id)
    await page.keyboard.press('g')
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(api).id)
    tmux('select-window', '-t', `main:${web.name}`)
    await page.goto(`/#/p/${encodeURIComponent(paneOf(api).id)}`)
    await expect(page.getByRole('button', { name: 'More' })).toHaveCount(0)
    await show.click()
    await expect.poll(() => tmux('list-clients', '-F', '#{pane_id}').trim()).toBe(paneOf(api).id)
  } finally {
    detach()
  }
})

/** The inbox's address, with or without its hash. */
const inbox = /\/(#\/)?$/

// The rows' addresses in the order the list shows them.
const rowsListed = (page: Page) =>
  page.locator('li.row a.row-link').evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''))

test('goes down and up the sessions with j and k, beside the list, and on a phone down its rows', async ({ page }) => {
  await paired(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await expect(row(page, web)).toBeVisible()
  const rows = await rowsListed(page)
  expect(rows.length).toBeGreaterThanOrEqual(3)
  const opened = (href = '') => page.locator(`.pane.list li.row.current a.row-link[href="${href}"]`)
  // From nothing open, j opens the first row, and each further j or k opens
  // the next in place of the one before, as the way on does.
  await page.keyboard.press('j')
  await expect(page).toHaveURL(new RegExp(`${rows[0]}$`))
  await expect(opened(rows[0])).toBeFocused()
  await page.keyboard.press('j')
  await expect(page).toHaveURL(new RegExp(`${rows[1]}$`))
  await expect(opened(rows[1])).toBeFocused()
  await page.keyboard.press('k')
  await page.keyboard.press('k')
  await expect(page).toHaveURL(new RegExp(`${rows[0]}$`))
  await page.goBack()
  await expect(page).toHaveURL(inbox)
  // A key with a modifier is the browser's.
  await page.keyboard.press('Alt+j')
  await expect(page).toHaveURL(inbox)
  // On a phone, j and k go down and up the inbox's rows, which Enter opens.
  await page.setViewportSize({ width: 393, height: 852 })
  await expect(page.locator('.pane.list')).toHaveCount(0)
  await page.keyboard.press('j')
  await page.keyboard.press('j')
  await expect(page.locator(`li.row a.row-link[href="${rows[1]}"]`)).toBeFocused()
  await expect(page).toHaveURL(inbox)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`${rows[1]}$`))
})

/** A row's wash, the pseudo-element that draws it: its box, how far that runs past the row's at either end, and how it draws. */
const washOf = (el: Locator, pseudo: '::before' | '::after') =>
  el.evaluate((e, pseudo) => {
    const r = e.getBoundingClientRect()
    const s = getComputedStyle(e, pseudo)
    const start = -Number.parseFloat(s.left)
    const end = -Number.parseFloat(s.right)
    return {
      left: r.left - start,
      right: r.right + end,
      start,
      end,
      fill: s.backgroundColor,
      radius: s.borderTopLeftRadius,
      ring: s.outlineStyle,
    }
  }, pseudo)

/**
 * Brings the keyboard's focus to a control as Tab does, so that it shows
 * the keyboard's ring, and says where the ring is drawn: round the control
 * itself, or on the wash a pseudo-element of the row draws.
 */
const ringOf = async (page: Page, control: Locator, row: Locator, pseudo: '::before' | '::after') => {
  await control.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(control).toBeFocused()
  return {
    own: await control.evaluate((e) => getComputedStyle(e).outlineStyle),
    wash: (await washOf(row, pseudo)).ring,
  }
}

/** The edges of an element's box. */
const edgesOf = (el: Locator) =>
  el.evaluate((e) => {
    const r = e.getBoundingClientRect()
    return { left: r.left, right: r.right }
  })

/** The keylines of the column an element stands in: the edges of what scrolls, inside its gutters and clear of its scrollbar. */
const keylinesOf = (el: Locator) =>
  el.evaluate((e) => {
    const scroll = e.closest('.scroll') as HTMLElement
    const left = scroll.getBoundingClientRect().left + scroll.clientLeft
    const s = getComputedStyle(scroll)
    return {
      left: left + Number.parseFloat(s.paddingLeft),
      right: left + scroll.clientWidth - Number.parseFloat(s.paddingRight),
    }
  })

/** Waits for the screen an element is on to finish coming in, so that what is measured of it stands still. */
const settled = (el: Locator) =>
  el.evaluate((e) => Promise.all((e.closest('.screen')?.getAnimations() ?? []).map((a) => a.finished)))

/** Whether two edges stand on one line, within the half pixel layout rounds to. */
const onLine = (a: { left: number; right: number }, b: { left: number; right: number }) =>
  Math.abs(a.left - b.left) < 0.5 && Math.abs(a.right - b.right) < 0.5

/** A page in a desktop's window, 1280 by 800, with a mouse, paired as `paired` pairs one, and its credential. */
async function desktop(browser: Browser) {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 800 }, hasTouch: false })
  const page = await context.newPage()
  const [mine] = await paired(page)
  return { context, page, mine }
}

/** A colour of the page's tokens, as the browser computes it. */
const tint = (page: Page, token: string) =>
  page.evaluate((token) => {
    const probe = document.createElement('i')
    probe.style.backgroundColor = `var(${token})`
    document.body.append(probe)
    const c = getComputedStyle(probe).backgroundColor
    probe.remove()
    return c
  }, token)

test('lights a row under a mouse on its wash, past the keylines its words keep, as beside the session it opened', async ({
  browser,
}) => {
  const { context, page } = await desktop(browser)
  await open(page, api)
  const list = await edgesOf(page.locator('.pane.list'))
  const none = 'rgba(0, 0, 0, 0)'
  const [hover, press, accent] = await Promise.all(['--hover', '--press', '--wash'].map((t) => tint(page, t)))

  // Beside the session it opened, the list marks its row with the accent,
  // from edge to edge of the list.
  const current = row(page, api)
  await expect.poll(async () => (await washOf(current, '::after')).fill).toBe(accent)
  expect(await washOf(current, '::after')).toMatchObject({ ...list, radius: '0px' })

  // A row under the pointer tints that same box, its dot and words clear
  // of its edges by the list's margin: no light outlines the words.
  const other = row(page, web)
  expect((await washOf(other, '::after')).fill).toBe(none)
  await other.locator('.name').hover()
  expect(await washOf(other, '::after')).toMatchObject({ ...list, fill: hover })
  await expect(other.locator('.lamp')).toHaveCount(0)
  const words = await edgesOf(other.locator('.row-link'))
  expect(words.left - list.left).toBeGreaterThanOrEqual(20)
  expect(list.right - words.right).toBeGreaterThanOrEqual(20)
  // The open session's row stays as it is under the pointer; a press shows
  // on a row, which then marks the session it opens.
  await current.locator('.name').hover()
  expect((await washOf(current, '::after')).fill).toBe(accent)
  await other.locator('.name').hover()
  await page.mouse.down()
  expect((await washOf(other, '::after')).fill).toBe(press)
  await page.mouse.up()
  await expect(page).toHaveURL(new RegExp(`s/${web.session}$`))
  await expect.poll(async () => (await washOf(other, '::after')).fill).toBe(accent)

  // The keyboard's ring goes round the wash, not round the words.
  expect(await ringOf(page, current.locator('.row-link'), current, '::after')).toEqual({ own: 'none', wash: 'solid' })
  await context.close()
})

test("lights the start sheet's Where and a directory to pick on a wash that keeps to their hairlines, where the column stands apart", async ({
  browser,
}) => {
  test.skip(!serves('dirs') || !serves('start'), 'tmag lists directories after 0.8.0')
  const { context, page } = await desktop(browser)
  // Where the column stands apart from the screen's edges, a row's box and
  // its hairlines stand on the keylines; its wash keeps to that box,
  // square, and what it says keeps a step inside it.
  await startIn(page, api)
  const where = picked(page)
  await expect(where).toBeVisible()
  await settled(where)
  const keylines = await keylinesOf(where)
  const hover = await tint(page, '--hover')
  await where.hover()
  const lit = await washOf(where, '::before')
  expect(lit).toMatchObject({ fill: hover, radius: '0px' })
  expect(onLine(lit, keylines)).toBe(true)
  expect(await where.evaluate((e) => getComputedStyle(e).borderTopWidth)).toBe('1px')
  expect((await edgesOf(where.locator('.icon').first())).left - lit.left).toBeGreaterThanOrEqual(12)
  expect(lit.right - (await edgesOf(where.locator('.where-change'))).right).toBeGreaterThanOrEqual(12)
  expect(await ringOf(page, where, where, '::before')).toEqual({ own: 'none', wash: 'solid' })
  await where.click()
  const folder = page.locator('.recent .folder').first()
  await expect(folder).toBeVisible()
  await settled(folder)
  await folder.hover()
  const folded = await washOf(folder, '::before')
  expect(folded).toMatchObject({ fill: hover, radius: '0px' })
  expect(onLine(folded, keylines)).toBe(true)
  expect(onLine(await edgesOf(page.locator('.recent .folders > li').first()), keylines)).toBe(true)
  expect((await edgesOf(folder.locator('.icon').first())).left - folded.left).toBeGreaterThanOrEqual(12)
  expect(await ringOf(page, folder, folder, '::before')).toEqual({ own: 'none', wash: 'solid' })
  await context.close()
})

test("keeps what lights under a mouse on a computer's keylines and its devices' hairlines", async ({ browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const { context, page, mine } = await desktop(browser)
  const other = mine && (await credentialBy(mine, 'tablet'))
  await page.goto('/')
  const it = (await computers(page)).first()
  const tablet = device(it, other?.id ?? '-')
  const revoke = tablet.getByRole('button', { name: 'Revoke tablet' })
  await expect(revoke).toBeVisible()
  await settled(revoke)
  const keylines = await keylinesOf(revoke)
  // A device's row spans the keylines, as the hairline between devices
  // does; the way to revoke it ends where they end, its word on the line
  // the row's words keep at its end.
  expect(onLine(await edgesOf(tablet), keylines)).toBe(true)
  const lit = await edgesOf(revoke)
  expect(Math.abs(lit.right - keylines.right)).toBeLessThan(0.5)
  const label = await edgesOf(tablet.locator('.label'))
  expect(label.left - keylines.left).toBeGreaterThanOrEqual(12)
  // Forget is a button as the ways to pair another device and to add a
  // computer are, its box on the keyline as theirs.
  const forget = it.getByRole('button', { name: 'Forget this computer' })
  await expect(forget).toHaveClass(/\btonal\b/)
  for (const b of [
    forget,
    it.getByRole('button', { name: 'Pair another device' }),
    page.getByRole('link', { name: 'Add a computer' }),
  ]) {
    expect(Math.abs((await edgesOf(b)).left - keylines.left)).toBeLessThan(0.5)
  }
  // Alerts are a row, washed on the keylines, its words where the devices' are.
  const alerts = it.locator('.alerts-row')
  await alerts.hover()
  const washed = await washOf(alerts, '::before')
  expect(washed.fill).toBe(await tint(page, '--hover'))
  expect(onLine(washed, keylines)).toBe(true)
  expect(Math.abs((await edgesOf(alerts.locator('.alerts-title'))).left - label.left)).toBeLessThan(0.5)
  await context.close()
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
  const copy = page.getByRole('button', { name: 'Copy the reply' }).last()
  await expect(copy).toBeVisible()
  await settled(copy)
  const block = page.locator('.reply').last().locator('figure.code-block')
  expect(Math.abs((await edgesOf(copy)).left - (await edgesOf(block)).left)).toBeLessThan(0.5)
  expect(Math.abs((await edgesOf(copy)).left - (await keylinesOf(copy)).left)).toBeLessThan(0.5)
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
  await expect(row(page, api)).toHaveClass(/done/, { timeout: 15_000 })
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('.reply').last()).toHaveText('answered: ended unseen')
  await page.keyboard.press('2')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/screen$`))
  await expect(page.locator('pre.terminal')).toBeVisible()
  if (serves('changes')) {
    await page.keyboard.press('3')
    await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/changes$`))
  }
  await page.keyboard.press('1')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('.timeline')).toBeVisible()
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
  if (serves('start')) {
    await page.getByRole('button', { name: 'More' }).click()
    await page.keyboard.press('2')
    await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
    await page.keyboard.press('Escape')
  }
  // From a session, n goes on to what waits in its place, as its way on
  // does, and nowhere once nothing else waits.
  person(`tmag send ${docs.session} 'ended unseen too'`)
  await expect(page.getByRole('link', { name: 'Next that waits on you, of 1' })).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${docs.session}$`))
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${docs.session}$`))
})

test('opens the request a link names, and says when it is no longer open', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(page.locator('.card')).toHaveCount(1)
  const request = session(api)?.requests[0]?.id ?? ''
  // Over what the directory changed, the request takes one line; the link
  // that names it shows it at the end of the turns, in view.
  if (serves('changes')) {
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.getByRole('link', { name: 'Allow Bash?' })).toBeVisible()
  }
  await page.goto(`/#/s/${api.session}/r/${request}`)
  await expect(page.getByRole('button', { name: 'Turns' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.timeline .card.focus').getByRole('heading')).toHaveText('Allow Bash?')
  await expect(page.locator('.card.focus')).toBeInViewport()
  await page.goto(`/#/s/${api.session}/r/answered-before`)
  await expect(page.locator('.timeline .card.muted')).toHaveText('The request this link names is no longer open.')
  await expect(page.locator('.card.muted')).toBeInViewport()
  await page.locator('.card:not(.muted)').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('keeps what was seen of the other sessions while the computer is slow to say which it is', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  person(`tmag send ${api.session} 'first unseen'`)
  person(`tmag send ${web.session} 'second unseen'`)
  await expect(row(page, api)).toHaveClass(/done/, { timeout: 15_000 })
  await expect(row(page, web)).toHaveClass(/done/, { timeout: 15_000 })
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue()
    },
  )
  await open(page, api)
  await expect(page.locator('.reply').last()).toHaveText('answered: first unseen')
  await back(page)
  await expect(row(page, api)).not.toHaveClass(/done/)
  await expect(row(page, web)).toHaveClass(/done/)
})

test('sees a turn that ended while the page was hidden only once it shows', async ({ page }) => {
  const hide = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await paired(page)
  await open(page, web)
  await expect(page.locator('.timeline')).toBeVisible()
  await hide(true)
  person(`tmag send ${web.session} 'while away'`)
  await expect(page.locator('.reply').last()).toHaveText('answered: while away', { timeout: 15_000 })
  await back(page)
  await expect(row(page, web)).toHaveClass(/done/)

  await tap(page, web)
  await person(`tmag send ${web.session} 'while away again'`)
  await expect(page.locator('.reply').last()).toHaveText('answered: while away again', { timeout: 15_000 })
  await hide(false)
  await back(page)
  await expect(row(page, web)).not.toHaveClass(/done/)
})

test('says why it forgot a computer while it works with another', async ({ page }) => {
  const [, two] = await paired(page, '', 'two')
  await page.goto('/')
  await expect(row(page, ops)).toBeVisible()
  person(`tmag auth revoke ${two?.id}`, 'two')
  await expect(page.getByRole('alert')).toContainText(
    'The computer two no longer accepts this device: its credential was revoked or expired.',
    { timeout: 15_000 },
  )
  await expect(row(page, ops)).toHaveCount(0)
  await expect(row(page, api)).toBeVisible()
  await page.getByRole('link', { name: 'Pair it again' }).click()
  await expect(page.getByRole('heading', { name: 'Add a computer' })).toBeVisible()
})

test('keeps a credential the computer issued when it does not say at once which it is', async ({ page }) => {
  await paired(page)
  let failed = false
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    (route) => {
      if (failed) return route.continue()
      failed = true
      return route.fulfill({ status: 503, json: { schema: 'tmag/http/v2', error: { code: 'busy', message: 'later' } } })
    },
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(row(page, ops)).toBeVisible({ timeout: 15_000 })
  expect(failed).toBe(true)
  await expect(await computers(page)).toHaveCount(2)
})

test('offers only what the computer serves', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'inspect', 'watch', 'read', 'request'] }),
  )
  await open(page, api)
  await expect(page.locator('.composer')).toHaveText('tmag has no way to prompt this session.')
})

test('goes on to what a link names once the computer it names is added', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  await expect(page.getByRole('heading', { name: 'Add a computer' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await expect(page.locator('header .name')).toHaveText('ops')
})

test('keeps the pairing a page made before it worked with several computers', async ({ page }) => {
  const c = await credential()
  await page.addInitScript((c) => {
    if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.credential', JSON.stringify(c))
  }, c)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tmag.credential'))).toBeNull()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]').length)).toBe(1)
})

test('works with a computer once, though it said which it is only after another address of it was added', async ({
  page,
}) => {
  await paired(page)
  let refused = 0
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => (refused++ < 1 ? route.fulfill({ status: 503, json: {} }) : route.continue()),
  )
  const before = serves('credentials') ? admitted() : []
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  // The notice in the bar says it; the list may say meanwhile that no
  // computer answers yet, as localhost tries again after its refusal.
  const notice = page.locator('.strip[role="alert"]')
  if (serves('credentials')) {
    // Found out late, the credential just made is revoked as well.
    await expect(notice).toContainText('That is localhost, which the page already works with.', {
      timeout: 20_000,
    })
    await expect(notice).not.toContainText('tmag auth revoke')
    await expect.poll(() => admitted()).toEqual(before)
  } else {
    await expect(notice).toContainText(
      'That is localhost, which the page already works with. On it, revoke the credential just made: tmag auth revoke ',
      { timeout: 20_000 },
    )
  }
  await page.goto('/')
  await expect(row(page, api)).toHaveCount(1)
  await expect(await computers(page)).toHaveCount(1)
})

test('keeps a credential just issued while the computer has not said which it is, across a reload', async ({
  page,
}) => {
  await paired(page)
  let hold = true
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    async (route) => {
      while (hold) await new Promise((r) => setTimeout(r, 100))
      await route.continue()
    },
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]').length))
    .toBe(2)
  await page.goto('/')
  await expect(row(page, ops)).toHaveCount(0)
  hold = false
  await expect(row(page, ops)).toBeVisible({ timeout: 20_000 })
})

test('keeps no credential it made at another address of a computer, and names the one it could not revoke', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  const before = admitted()
  // The page's revocation of it never arrives.
  await page.route(
    (url) => url.pathname === '/again/v2/credentials/revoke',
    (route) => route.abort(),
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.getByRole('alert')).toContainText('still list the credential just made, ')
  const made = admitted().filter((id) => !before.includes(id))
  expect(made).toHaveLength(1)
  await expect(page.getByRole('alert')).toHaveText(
    `That is localhost, which the page already works with. If its devices under Computers still list the credential just made, ${made[0]}, revoke it there.`,
  )
  // No one holds it: the page kept no token of it.
  const kept = await page.evaluate(() => localStorage.getItem('tmag.computers') ?? '')
  expect(kept).not.toContain(made[0])
  // The person revokes it among the devices of the computer the page kept.
  await page.goto('/')
  const it = (await computers(page)).first()
  await device(it, made[0] ?? '-')
    .getByRole('button', { name: /^Revoke/ })
    .click()
  await it.locator('.confirm').getByRole('button', { name: 'Revoke' }).click()
  await expect(page.locator('.snack-text')).toContainText('Revoked')
  expect(admitted()).toEqual(before)
})

test('tells what became of the credential made at another address of a computer, though the person left', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  let answer: () => void = () => {}
  const held = new Promise<void>((go) => {
    answer = go
  })
  await page.route(
    (url) => url.pathname === '/again/v2/credentials/revoke',
    async (route) => {
      await held
      await route.fulfill({
        status: 503,
        json: { schema: 'tmag/http/v2', error: { code: 'authorization_unavailable', message: 'not now' } },
      })
    },
  )
  await page.goto('/')
  await computers(page)
  await page.getByRole('link', { name: 'Add a computer' }).click()
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  const revoking = page.waitForRequest((r) => new URL(r.url()).pathname === '/again/v2/credentials/revoke')
  await page.getByRole('button', { name: 'Pair' }).click()
  await revoking
  // The person leaves while the revocation is on its way.
  await back(page)
  await expect(page.getByRole('heading', { name: 'Computers' })).toBeVisible()
  answer()
  await expect(page.getByRole('alert')).toContainText(
    'That is localhost, which the page already works with. If its devices under Computers still list the credential just made, ',
  )
})

test('works once with a computer it kept twice', async ({ page }) => {
  const [a, b] = [await credential(), await credential()]
  const info = await page.request.get('/v2/info', { headers: { Authorization: `Bearer ${a?.token}` } })
  const { instance } = await info.json()
  await page.addInitScript(
    (s) => {
      if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
    },
    [
      { name: '', credential: a, instance },
      { name: 'again', credential: b, instance },
    ],
  )
  // The address kept says which computer it is first; the other has said nothing yet.
  await page.route(
    (url) => url.pathname === '/again/v2/info',
    async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue().catch(() => {})
    },
  )
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('That is localhost, which the page already works with.')
  await expect(row(page, api)).toHaveCount(1)
  await expect(await computers(page)).toHaveCount(1)
  if (serves('credentials')) {
    // The credential of the address it forgot is revoked, by what the kept one said.
    await expect(page.getByRole('alert')).not.toContainText('tmag auth revoke')
    await expect.poll(() => admitted()).not.toContain(b?.id)
    expect(admitted()).toContain(a?.id)
  }
})

test('reads nothing of a session its computer does not serve', async ({ page }) => {
  await paired(page)
  const reads: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname === '/v2/read' && reads.push(r.url()))
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'watch'] }),
  )
  await open(page, api)
  await expect(page.locator('main .empty')).toHaveText("tmag on this computer does not read a session's turns.")
  expect(reads).toEqual([])
})

test('forgets where a link went once the person leaves adding its computer', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  // Back goes to the link it came from, and on to the sessions.
  await back(page)
  await expect(page.getByRole('button', { name: 'Add it' })).toBeVisible()
  await back(page)
  await computers(page)
  await page.getByRole('link', { name: 'Add a computer' }).click()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('')
})

test('watches a computer once, though the page wakes while it says which it is', async ({ page }) => {
  await paired(page)
  const watches: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname === '/v2/watch' && watches.push(r.url()))
  let hold = true
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      while (hold) await new Promise((r) => setTimeout(r, 100))
      await route.continue()
    },
  )
  await page.goto('/')
  await page.evaluate(() => dispatchEvent(new Event('online')))
  hold = false
  await expect(row(page, api)).toBeVisible()
  await page.waitForTimeout(1000)
  expect(watches).toHaveLength(1)
})

test('sends to a session of a computer that serves sends but not reads', async ({ page }) => {
  await paired(page)
  const reads: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname === '/v2/read' && reads.push(r.url()))
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'watch', 'send'] }),
  )
  await open(page, api)
  await prompt(page, 'sent without reading')
  await expect.poll(() => said(api)).toContain('sent without reading')
  expect(reads).toEqual([])
})

test('leaves the person where they went while a pairing they left ends', async ({ page }) => {
  await paired(page)
  let hold = true
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    async (route) => {
      while (hold) await new Promise((r) => setTimeout(r, 100))
      await route.continue()
    },
  )
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]').length))
    .toBe(2)
  await back(page)
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
  await tap(page, api)
  // The pairing ends once the computer it added is watched.
  const watched = page.waitForRequest((r) => new URL(r.url()).pathname === '/two/v2/watch')
  hold = false
  await watched
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
})

test('starts an agent from the page, and opens it', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  const sid = '0e000000-0000-7000-8000-00000000000e'
  const started = startable({ FAKE_SESSION: sid, FAKE_HOOKS: '1', FAKE_TURN_MS: '500' })
  try {
    await paired(page)
    await page.goto('/')
    await page.getByRole('link', { name: 'New agent', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'New agent' })).toBeVisible()
    await picked(page).click()
    await page.getByRole('textbox', { name: 'Directory' }).fill(session(api)?.cwd ?? '')
    const first = page.getByRole('textbox', { name: 'Prompt' })
    await expect(first).toHaveAttribute('placeholder', 'Optional. Without one, it waits for your first prompt.')
    await first.fill('from the start sheet')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`#/s/${sid}$`), { timeout: 30_000 })
    await expect(page.locator('.reply .md').last()).toHaveText('answered: from the start sheet', { timeout: 15_000 })
  } finally {
    started.stop()
  }
})

// stalled answers a start with the 504 of an agent whose pane shows no
// session in time, as tmag gives it, once go is called.
function stalled(page: Page, pane: { server: string; id: string }) {
  const { held, go } = hold()
  void page.route(
    (url) => url.pathname === '/v2/act',
    async (route) => {
      if (route.request().postDataJSON().verb !== 'start') return route.continue()
      await held
      await route.fulfill({
        status: 504,
        json: {
          schema: 'tmag/v2',
          error: {
            code: 'timeout',
            message: `the agent started in ${pane.id}, which shows no session tmag can prove yet`,
          },
          pane,
        },
      })
    },
  )
  return go
}

test('opens the pane of an agent that shows no session yet, with keys to answer it and its prompt kept', async ({
  page,
}) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  const pane = paneOf(docs)
  stalled(page, pane)()
  await page.goto('/#/start')
  // Opened before the page knows its sessions, it chooses where they run once it does.
  await expect(picked(page)).toContainText('/')
  await picked(page).click()
  await page.getByRole('textbox', { name: 'Directory' }).fill(session(docs)?.cwd ?? '')
  await page.getByRole('textbox', { name: 'Prompt' }).fill('held for its session')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'docs' })).toBeVisible()
  await expect(page.locator('header .meta')).toHaveText('Pi · started')
  await expect(page.locator('.terminal')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Escape' })).toBeVisible()
  // Its pane shows a session, as the agent's would once its dialog is answered.
  await expect(page.locator('.dock .notice')).toContainText('Pi started. Your prompt waits in its message box.')
  await page.getByRole('link', { name: 'Open its session' }).click()
  await expect(page.locator('header .name')).toHaveText('docs')
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('held for its session')
})

test('leaves the person where they went while a start they left ends', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  const pane = paneOf(docs)
  const go = stalled(page, pane)
  await startIn(page, docs)
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await back(page)
  await tap(page, api)
  go()
  await page.getByRole('link', { name: 'Open its pane' }).click()
  await expect(page.getByRole('heading', { name: 'docs' })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
})

test('leaves the person on the start sheet of another computer while a start they left there ends', async ({
  page,
}) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page, '', 'two')
  const pane = paneOf(docs)
  const go = stalled(page, pane)
  await startIn(page, docs)
  await expect(page.getByRole('radio', { name: 'localhost' })).toBeChecked()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await page.goto('/#/two/start')
  await expect(page.getByRole('radio', { name: 'two' })).toBeChecked()
  go()
  await expect(page.getByRole('link', { name: 'Open its pane' })).toBeVisible()
  await expect(page).toHaveURL(/#\/two\/start$/)
})

test('starts on the computer its link names, once that computer says it starts agents', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page, '', 'two')
  await page.goto('/#/two/start')
  await expect(page.getByRole('radio', { name: 'two' })).toBeChecked()
})

// startFailed answers a start with an agent that started and a prompt that
// then failed with error.
function startFailed(page: Page, status: number, error: { code: string; message: string }) {
  return page.route(
    (url) => url.pathname === '/v2/act',
    (route) =>
      route.fulfill({ status, json: { schema: 'tmag/v2', error, started: { id: api.session, agent: 'claude' } } }),
  )
}

test('says when a started agent did not get its prompt, and keeps the prompt for it', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  await startFailed(page, 409, { code: 'refused:busy', message: 'it works' })
  await startIn(page, api)
  await page.getByRole('textbox', { name: 'Prompt' }).fill('never given')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    'It started, but tmag did not give it your prompt, which waits in its message box: it cannot take a prompt while it works',
  )
  await page.getByRole('link', { name: 'Open it' }).click()
  await expect(page.locator('header .name')).toHaveText('api')
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('never given')
})

test('says when it is unknown whether a started agent got its prompt, and keeps no copy in its message', async ({
  page,
}) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  await startFailed(page, 500, { code: 'error', message: 'delivered but not logged; do not repeat it' })
  await startIn(page, api)
  await page.getByRole('textbox', { name: 'Prompt' }).fill('maybe given')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('It started, and whether it got the prompt is unknown')
  await page.getByRole('link', { name: 'Open it' }).click()
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  // The sheet still holds it, for the person to see what it was.
  await back(page)
  await expect(page.getByRole('textbox', { name: 'Prompt' })).toHaveValue('maybe given')
})

test('shows no screen of a pane tmag no longer finds, and reads and types there no more', async ({ page }) => {
  await paired(page)
  let gone = false
  let reads = 0
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('lines'),
    (route) => {
      reads++
      return gone
        ? route.fulfill({
            status: 404,
            json: { schema: 'tmag/v2', error: { code: 'not_found', message: 'not found in pane %1' } },
          })
        : route.continue()
    },
  )
  await page.goto(`/#/p/${encodeURIComponent(paneOf(api).id)}`)
  await expect(page.locator('.terminal')).toContainText('ready')
  gone = true
  // Its session ended with it, as an agent's does: nothing failed.
  await expect(page.locator('.state-title')).toHaveText('Its window closed')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('.terminal')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Escape' })).toHaveCount(0)
  await expect(page.locator('.state').getByRole('link', { name: 'Open its session' })).toBeVisible()
  const read = reads
  await page.waitForTimeout(2500)
  expect(reads).toBe(read)
})

test('reads no pane on a computer that serves no reads', async ({ page }) => {
  await paired(page)
  const reads: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname === '/v2/read' && reads.push(r.url()))
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'watch', 'keys'] }),
  )
  await page.goto(`/#/p/${encodeURIComponent(paneOf(api).id)}`)
  await expect(page.locator('.state-body')).toHaveText('tmag on this computer does not read a pane.')
  await expect(page.getByRole('button', { name: 'Escape' })).toHaveCount(0)
  expect(reads).toEqual([])
})

// silent starts Claude Code with no hooks in a directory of its own, as an
// agent that shows a dialog before its first hook: tmag finds its pane, and
// no session in it. stop closes its window, once.
async function silent(name: string) {
  const d = process.env.TMAG_E2E_DIR ?? ''
  mkdirSync(join(d, 'work', name), { recursive: true })
  const dir = realpathSync(join(d, 'work', name))
  tmux('new-window', '-d', '-n', name, '-c', dir, join(d, 'bin', 'claude'))
  const listed = () => JSON.parse(person('tmag list --json')).panes.find((p: { cwd?: string }) => p.cwd === dir)
  await expect.poll(() => listed()?.id ?? '').not.toBe('')
  const { server, id } = listed()
  let open = true
  return {
    dir,
    pane: { server, id } as { server: string; id: string },
    // It goes with its directory, which no other test lists.
    stop() {
      if (open) tmux('kill-window', '-t', `main:${name}`)
      open = false
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('names a pane by its project and agent until it shows a session, and says when its window closed first', async ({
  page,
}) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  const quiet = await silent('notes')
  try {
    await paired(page)
    stalled(page, quiet.pane)()
    await startIn(page, api)
    await page.getByRole('textbox', { name: 'Prompt' }).fill('held for later')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'notes' })).toBeVisible()
    await expect(page.locator('header .meta')).toHaveText('Claude Code · no session yet')
    await expect(page.locator('.dock .notice')).toHaveText(
      'Your prompt is kept: it goes into the message box once Claude Code shows its session.',
    )
    await expect(page.locator('.terminal')).toContainText('ready')
    await expect(page.getByRole('button', { name: 'Escape' })).toBeVisible()
    // It quits before its first hook, as an agent does when its dialog is
    // declined: nothing is typed there any more, and the prompt it held goes
    // along to another agent started there.
    quiet.stop()
    await expect(page.locator('.state-title')).toHaveText('Not started')
    await expect(page.locator('.state-body')).toHaveText(
      'Its window closed before it showed a session, so it did not get your prompt.',
    )
    await expect(page.locator('header .meta')).toHaveText('Claude Code · no session')
    await expect(page.locator('.dock')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'notes' })).toBeVisible()
    await page.getByRole('link', { name: 'New agent here' }).click()
    await expect(page).toHaveURL(new RegExp(`#/start/${encodeURIComponent(quiet.dir)}$`))
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toHaveValue('held for later')
  } finally {
    quiet.stop()
  }
})

test('lists the pane of an agent that shows no session yet, and says no agent runs only where none does', async ({
  page,
}) => {
  const notes = await silent('notes')
  try {
    await paired(page)
    await page.goto('/')
    // It is a row of its project as a session's is, named by its agent, as
    // the sessions there are, and opens its pane's screen.
    const project = page.getByRole('region', { name: 'notes' })
    const it = project.locator('li.row')
    await expect(it).toHaveCount(1)
    await expect(it.locator('.name')).toHaveText('Claude Code')
    await expect(it.locator('.meta')).toHaveText('no session yet')
    const font = (l: Locator) => l.evaluate((e) => getComputedStyle(e).font)
    expect(await font(it.locator('.name'))).toBe(await font(row(page, api).locator('.name')))
    expect(await font(it.locator('.meta'))).toBe(await font(row(page, api).locator('.meta')))
    expect((await it.locator('.row-link').boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await it.locator('.row-link').click()
    await expect
      .poll(() => new URL(page.url()).hash)
      .toBe(`#/p/${encodeURIComponent(`${notes.pane.server}:${notes.pane.id}`)}`)
    await expect(page.getByRole('heading', { name: 'notes' })).toBeVisible()
    await expect(page.locator('header .meta')).toHaveText('Claude Code · no session yet')
    await expect(page.locator('.terminal')).toContainText('ready')
    // Where no session runs and that pane's agent does, no agent is said
    // not to run.
    const listed = JSON.parse(person('tmag list --json')).panes.find((p: { cwd?: string }) => p.cwd === notes.dir)
    await quiet(page, [listed])
    await page.goto('/')
    await page.reload()
    await expect(it).toHaveCount(1)
    await expect(page.getByText('Nothing waits on you.')).toBeVisible()
    await expect(page.locator('.state')).toHaveCount(0)
  } finally {
    notes.stop()
  }
})

test('types into what a session shows, on the screen the person reads', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await open(page, api)
  await page.getByRole('button', { name: 'Screen' }).click()
  await expect(page.locator('.terminal')).toContainText('ready')
  // The line in the field goes before whichever key is pressed; what the
  // person writes while it is typed waits for the next key, which waits for
  // the screen to be read again.
  await page.getByRole('textbox', { name: 'Type' }).fill('typed on')
  await page.getByRole('button', { name: 'Space', exact: true }).click()
  await page.getByRole('textbox', { name: 'Type' }).fill('the screen')
  await page.getByRole('button', { name: 'Enter' }).click()
  await expect.poll(() => said(api)).toContain('typed on the screen')
  await expect(page.getByRole('textbox', { name: 'Type' })).toHaveValue('')
})

test('waits to type again until the screen is read again', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  let failing = false
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('lines'),
    (route) =>
      failing
        ? route.fulfill({ status: 503, json: { schema: 'tmag/v2', error: { code: 'backend', message: 'not now' } } })
        : route.continue(),
  )
  await page.route(
    (url) => url.pathname === '/v2/act',
    async (route) => {
      const res = await route.fetch()
      failing = true
      await route.fulfill({ response: res })
    },
  )
  await open(page, api)
  await page.getByRole('button', { name: 'Screen' }).click()
  await page.getByRole('button', { name: 'Escape' }).click()
  await expect(page.locator('.stale')).toContainText('Not read again: not now')
  await expect(page.getByRole('button', { name: 'Escape' })).toBeDisabled()
  // The two-second reads fail too: the bar waits for one that does not.
  await page.waitForTimeout(2500)
  await expect(page.getByRole('button', { name: 'Escape' })).toBeDisabled()
  failing = false
  await expect(page.getByRole('button', { name: 'Escape' })).toBeEnabled()
  await expect(page.locator('.stale')).toHaveCount(0)
})

test('types nothing on a screen that changed since it was read', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('lines'),
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      doc.screen = doc.screen.replace(/:.*$/, `:${'0'.repeat(64)}`)
      await route.fulfill({ response: res, json: doc })
    },
  )
  await open(page, api)
  await page.getByRole('button', { name: 'Screen' }).click()
  const before = said(api).length
  await page.getByRole('button', { name: 'Escape' }).click()
  await expect(page.getByRole('status').last()).toHaveText(
    'Not typed: the screen changed before it was typed. Look at it again.',
  )
  expect(said(api).length).toBe(before)
})

// repository makes an agent's directory a repository whose one commit, on
// branch, parse.go changes in the work tree, for as long as run runs; then
// it leaves the directory as it found it.
async function repository(
  a: Agent,
  run: (dir: string, git: (...args: string[]) => void) => Promise<void>,
  branch = 'main',
) {
  const dir = session(a)?.cwd ?? ''
  const found = new Set(readdirSync(dir))
  const git = (...args: string[]) => {
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  }
  try {
    git('init', '-q', '-b', branch)
    writeFileSync(join(dir, '.gitignore'), 'out\n*.jsonl\n')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n\nfunc Parse() {}\n')
    await run(dir, git)
  } finally {
    for (const name of readdirSync(dir)) if (!found.has(name)) rmSync(join(dir, name), { recursive: true, force: true })
  }
}

test("shows what an agent's directory changed, and puts what the person says of a line in its message", async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    await paired(page)
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    const file = page.getByRole('button', { name: /parse\.go/ })
    await expect(file).toContainText('+2 −0')
    // A file is a row that ends in a chevron, which turns as its patch shows.
    expect((await chevron(file)).short).toBeLessThanOrEqual(1)
    await file.click()
    await expect.poll(() => turned(file)).toBe(true)
    await page.locator('.patch .line.added', { hasText: 'func Parse() {}' }).click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('name it Read')
    // The agent changes the file while the comment is written: the comment
    // stays with its line, and is sent as the file numbers that line now.
    writeFileSync(join(dir, 'parse.go'), 'package parse\n\n// Parse parses.\nfunc Parse() {}\n')
    person(`tmag send ${api.session} 'look again'`)
    await expect(page.locator('.patch .line.added', { hasText: '// Parse parses.' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveValue('name it Read')
    await page.getByRole('button', { name: 'Add' }).click()
    await expect(page.locator('.patch .comment').locator('..').locator('.code')).toHaveText('func Parse() {}')
    await page.getByRole('button', { name: 'Put in the message' }).click()
    await expect(page.getByRole('button', { name: 'Turns' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(
      'parse.go:4: name it Read\n> func Parse() {}',
    )
    await idle(api)
    await page.getByRole('button', { name: 'Send' }).click()
    await expect.poll(() => said(api).join('\n')).toContain('parse.go:4: name it Read\n> func Parse() {}')
    // Its turn ends, so that the next test finds the agent idle.
    await expect(page.locator('.reply .md').last()).toHaveText('answered: > func Parse() {}')
  })
})

test("keeps the hairlines of a directory's files on the keylines where the list has room, as every list's", async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async () => {
    await paired(page)
    await page.setViewportSize({ width: 700, height: 900 })
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    const file = page.getByRole('button', { name: /parse\.go/ })
    await expect(file).toBeVisible()
    const [files, keylines, row] = await Promise.all(
      [page.locator('.files'), page.locator('.changes'), file].map((l) => l.boundingBox()),
    )
    expect(files?.x).toBe(keylines?.x)
    expect(files?.width).toBe(keylines?.width)
    expect(row?.x).toBe(keylines?.x)
  })
})

test("runs a patch on past the reading measure beside the list, from the bar's keyline, and edge to edge on a phone", async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async () => {
    await paired(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: /parse\.go/ }).click()
    const patch = page.locator('.patch')
    await expect(patch).toBeVisible()
    const [title, turns, changes] = await Promise.all(
      [page.locator('.pane.detail .bar-top .name'), page.locator('.pane.detail .tabs'), page.locator('.changes')].map(
        (l) => l.boundingBox(),
      ),
    )
    // The list of changes starts on the keyline of the bar's title, and runs
    // on past the 720 px the turns read in.
    expect(changes?.x).toBe(title?.x)
    expect(changes?.x).toBe(turns?.x)
    expect(changes?.width).toBeGreaterThan(840)
    // The turns keep their measure.
    await page.getByRole('button', { name: 'Turns' }).click()
    await expect.poll(async () => (await page.locator('.timeline').boundingBox())?.width).toBeLessThanOrEqual(720)
    // On a phone, a patch runs from edge to edge.
    await page.setViewportSize({ width: 393, height: 852 })
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: /parse\.go/ }).click()
    await expect(patch).toBeVisible()
    const box = await patch.boundingBox()
    expect(box?.x).toBe(0)
    expect(box?.width).toBe(393)
  })
})

test('keeps the comment being written across a reload, and while its file goes back to HEAD', async ({ page }) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    await paired(page)
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: /parse\.go/ }).click()
    await page.locator('.patch .line.added', { hasText: 'func Parse() {}' }).click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('kept while it goes')
    // One comment at a time: no other line begins one meanwhile.
    await expect(page.locator('.patch button.line')).toHaveCount(0)
    await page.reload()
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveValue('kept while it goes')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n')
    person(`tmag send ${api.session} 'look again'`)
    await expect(page.locator('.changes .state-title')).toHaveText(
      compares() ? 'Nothing changed since main' : 'Nothing changed against HEAD',
    )
    await expect(page.locator('.changes > .moved')).toContainText('Writing on parse.go:3')
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveValue('kept while it goes')
    await page.getByRole('button', { name: 'Add' }).click()
    await expect(page.locator('.put')).toContainText('1 comment')
    await idle(api)
  })
})

test('says when what a directory changed could not be read again, and takes no comment on it', async ({ page }) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async () => {
    await paired(page)
    let failing = false
    await page.route(
      (url) => url.pathname === '/v2/changes',
      (route) =>
        failing
          ? route.fulfill({ status: 503, json: { schema: 'tmag/v2', error: { code: 'backend', message: 'not now' } } })
          : route.continue(),
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: /parse\.go/ }).click()
    await expect(page.locator('.patch button.line.added')).toHaveCount(2)
    failing = true
    await page.getByRole('button', { name: 'Turns' }).click()
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.locator('.changes > .stale')).toContainText('Not read again: not now')
    await page.getByRole('button', { name: /parse\.go/ }).click()
    await expect(page.locator('.patch .stale')).toContainText('Not read again: not now')
    await expect(page.locator('.patch button.line')).toHaveCount(0)
    failing = false
    await page.locator('.patch .stale').getByRole('button', { name: 'Read again' }).click()
    await expect(page.locator('.patch button.line.added')).toHaveCount(2)
  })
})

test('shows what a branch changed since main and its commits, and comments on lines it committed', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(api, async (dir, git) => {
    writeFileSync(join(dir, 'old.go'), 'package parse\n\nfunc Old() {}\n')
    git('add', 'old.go')
    git('commit', '-q', '-m', 'add Old')
    git('checkout', '-q', '-b', 'feat/lex')
    writeFileSync(join(dir, 'lex.go'), 'package parse\n\nfunc Lex() {}\n')
    writeFileSync(join(dir, 'old.go'), 'package parse\n')
    git('add', 'lex.go', 'old.go')
    git('commit', '-q', '-m', 'feat: lex, without Old')
    await paired(page)
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.locator('.since-head .against')).toHaveText('Since main')
    // The count carries its chevron right after it.
    const made = (await chevron(page.getByRole('button', { name: '1 commit' }))).after
    expect(made).toBeGreaterThanOrEqual(2)
    expect(made).toBeLessThanOrEqual(8)
    await page.getByRole('button', { name: '1 commit' }).click()
    await expect(page.getByRole('button', { name: '1 commit' })).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('.commit .subject')).toHaveText(['feat: lex, without Old'])
    await expect(page.locator('.commit .sha')).toHaveText([/^[0-9a-f]{7}$/])
    await expect(page.locator('.commit .when')).toHaveText([/^(now|\d+s)$/])
    // What HEAD committed, and what it has not; how each changed, in words too.
    await expect(page.locator('.file .path')).toHaveText(['lex.go', 'old.go', 'parse.go'])
    const lex = page.getByRole('button', { name: /lex\.go/ })
    await expect(lex.locator('.status')).toHaveText('A')
    await expect(lex).toHaveAccessibleName('new lex.go +3 −0')
    await expect(lex.locator('.tag')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /parse\.go/ }).locator('.tag')).toHaveText('uncommitted')

    // A patch is read since the very commit the list compared with.
    const read = page.waitForRequest((r) => new URL(r.url()).searchParams.get('file') === 'lex.go')
    await lex.click()
    expect(new URL((await read).url()).searchParams.get('base')).toMatch(/^[0-9a-f]{40}$/)
    await page.locator('.patch .line.added', { hasText: 'func Lex() {}' }).click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('export it?')
    await page.getByRole('button', { name: 'Add' }).click()
    await page.getByRole('button', { name: /old\.go/ }).click()
    await page.locator('.patch .line.removed', { hasText: 'func Old() {}' }).click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('why drop it?')
    await page.getByRole('button', { name: 'Add' }).click()

    // Only what is not committed: what was said of the files it no longer
    // lists stays in sight, and a removed line names the base it counts from.
    await page.getByRole('button', { name: 'Compare with…' }).click()
    await page.getByRole('button', { name: 'Uncommitted only' }).click()
    await expect(page.locator('.since-head .against')).toHaveText('Uncommitted')
    await expect(page.locator('.file .path')).toHaveText(['parse.go'])
    await expect(page.locator('.changes > .moved .comment')).toHaveText([
      'lex.go:3 func Lex() {} export it?',
      'old.go:3 func Old() {} why drop it?',
    ])
    await page.getByRole('button', { name: 'Put in the message' }).click()
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(
      'lex.go:3: export it?\n> func Lex() {}\nold.go:3 (removed since main): why drop it?\n> func Old() {}',
    )
    await page.getByRole('textbox', { name: 'Message' }).fill('')

    // A base that names no commit changes nothing of what shows; the form
    // opens again on it, selected, to be named again.
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: 'Compare with…' }).click()
    const base = page.getByRole('textbox', { name: 'Base' })
    await base.fill('nope')
    await page.getByRole('button', { name: 'Compare', exact: true }).click()
    await expect(page.locator('.since [role="alert"]')).toContainText('Not compared with nope: "nope" names no commit')
    await expect(page.locator('.since [role="alert"]')).not.toContainText('no base:')
    await expect(base).toBeFocused()
    expect(await base.evaluate((e: HTMLInputElement) => [e.selectionStart, e.selectionEnd])).toEqual([0, 4])
    await expect(page.locator('.since-head .against')).toHaveText('Uncommitted')
    await expect(page.locator('.file .path')).toHaveText(['parse.go'])
    await base.fill('main')
    await page.getByRole('button', { name: 'Compare', exact: true }).click()
    await expect(page.locator('.file .path')).toHaveText(['lex.go', 'old.go', 'parse.go'])
    // The keyboard is back where the base was asked for.
    await expect(page.getByRole('button', { name: 'Compare with…' })).toBeFocused()
  })
})

test('shows a patch with the list of its base, though HEAD moved since the list was read', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(api, async (dir, git) => {
    writeFileSync(join(dir, 'old.go'), 'package parse\n\nfunc Old() {}\n')
    git('add', 'old.go')
    git('commit', '-q', '-m', 'add Old')
    git('checkout', '-q', '-b', 'feat/lex')
    writeFileSync(join(dir, 'old.go'), 'package parse\n')
    git('commit', '-q', '-a', '-m', 'feat: without Old')
    await paired(page)
    let failing = false
    await page.route(
      (url) => url.pathname === '/v2/changes' && !url.searchParams.has('file'),
      (route) =>
        failing
          ? route.fulfill({ status: 503, json: { schema: 'tmag/v2', error: { code: 'backend', message: 'not now' } } })
          : route.continue(),
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.getByRole('button', { name: '1 commit' })).toBeVisible()
    // HEAD goes back past main's last commit, and no agent reports it: the
    // patch compares with another commit than the list, and shows no line
    // while the list cannot be read again.
    git('reset', '-q', '--soft', 'HEAD~2')
    failing = true
    const old = page.getByRole('button', { name: /old\.go/ })
    await old.click()
    await expect(page.locator('.files .muted')).toHaveText(
      'Its base moved since the list was read: reading what changed again…',
    )
    await expect(page.locator('.changes > .stale')).toContainText('Not read again: not now')
    await expect(page.locator('.patch')).toHaveCount(0)
    failing = false
    await page.locator('.changes > .stale').getByRole('button', { name: 'Read again' }).click()
    await expect(old.locator('.status')).toHaveText('A')
    await expect(page.getByRole('button', { name: /commit/ })).toHaveCount(0)
    await expect(page.locator('.patch .line.added', { hasText: 'package parse' })).toBeVisible()
    await expect(page.locator('.patch .line.removed')).toHaveCount(0)
  })
})

test('shows no line of a patch whose tmag does not say what it compares with', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(api, async () => {
    await paired(page)
    await page.route(
      (url) => url.pathname === '/v2/changes' && url.searchParams.has('file'),
      async (route) => {
        const res = await route.fetch()
        const doc = await res.json()
        delete doc.base
        await route.fulfill({ response: res, json: doc })
      },
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: /parse\.go/ }).click()
    await expect(page.locator('.files .muted')).toHaveText(
      'tmag on this computer does not say what this patch compares with: update it to see its lines.',
    )
    await expect(page.locator('.patch')).toHaveCount(0)
  })
})

test('compares with master in a repository that has no main', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(
    api,
    async () => {
      await paired(page)
      await open(page, api)
      await page.getByRole('button', { name: 'Changes' }).click()
      await expect(page.locator('.since-head .against')).toHaveText('Since master')
      await expect(page.getByRole('button', { name: /parse\.go/ }).locator('.status')).toHaveText('M')
    },
    'master',
  )
})

test('shows what a directory changed against HEAD where tmag compares with no base', async ({ page }) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async () => {
    await paired(page)
    // As a tmag that compares only with HEAD answers: without a base.
    await page.route(
      (url) => url.pathname === '/v2/changes' && !url.searchParams.has('file'),
      async (route) => {
        const res = await route.fetch()
        const doc = await res.json()
        if (doc.changes) {
          delete doc.changes.base
          for (const f of doc.changes.files) delete f.since
        }
        await route.fulfill({ response: res, json: doc })
      },
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.getByRole('button', { name: /parse\.go/ }).locator('.status')).toHaveText('M')
    await expect(page.locator('.since')).toHaveCount(0)
  })
})

test('says when what a directory changed could not be read at all, and reads it again', async ({ page }) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async () => {
    await paired(page)
    let failing = true
    await page.route(
      (url) => url.pathname === '/v2/changes',
      (route) =>
        failing
          ? route.fulfill({ status: 503, json: { schema: 'tmag/v2', error: { code: 'backend', message: 'not now' } } })
          : route.continue(),
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.locator('.changes .state-title')).toHaveText('Not read')
    await expect(page.locator('.changes .state-body')).toHaveText('Not now.')
    failing = false
    await page.getByRole('button', { name: 'Read again' }).click()
    await expect(page.getByRole('button', { name: /parse\.go/ })).toBeVisible()
  })
})

test("shows a patch as its hunks, numbered in one gutter, without git's header, and its files' paths from ~", async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    mkdirSync(join(dir, 'cmd', 'parse'), { recursive: true })
    writeFileSync(join(dir, 'cmd', 'parse', 'main.go'), 'package main\n\nfunc main() {}\n')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n\n// Parse reads a term.\nfunc Parse() {}\n')
    await paired(page)
    // The computer's home holds the agents' directories, as a person's does.
    const home = dirname(dirname(realpathSync(dir)))
    await page.route(
      (url) => url.pathname === '/v2/dirs' && !url.searchParams.has('dir'),
      async (route) => {
        const res = await route.fetch()
        const doc = await res.json()
        await route.fulfill({ response: res, json: { ...doc, places: { ...doc.places, home } } })
      },
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    // The home a path is written from comes with the directories, which
    // tmag lists after 0.8.0; without it, the path is whole.
    await expect(page.locator('.changes .top')).toHaveText(serves('dirs') ? '~/work/api' : realpathSync(dir))
    const main = page.getByRole('button', { name: /main\.go/ })
    await expect(main.locator('.dir')).toHaveText('cmd/parse/')
    await expect(main.locator('.name')).toHaveText('main.go')
    const parse = page.getByRole('button', { name: /parse\.go/ })
    await parse.click()
    await expect(parse).toHaveAttribute('aria-expanded', 'true')
    const patch = page.locator('.patch')
    await expect(patch.locator('.hunk')).toHaveText(['@@ -1 +1,4 @@'])
    await expect(patch).not.toContainText('diff --git')
    await expect(patch).not.toContainText('+++')
    await expect(patch.locator('.line .no')).toHaveText(['1', '2', '3', '4'])
    await expect(patch.locator('.line.added')).toHaveCount(3)
    await parse.click()
    await expect(patch).toHaveCount(0)
  })
})

test('offers another base where nothing changed since its base, under what offers it', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(api, async (_dir, git) => {
    git('commit', '-q', '-a', '-m', 'feat: parse')
    await paired(page)
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page.locator('.changes .state-title')).toHaveText('Nothing changed since main')
    await expect(page.locator('.since-head')).toHaveCount(0)
    const other = page.getByRole('button', { name: 'Compare with…' })
    await other.click()
    await expect(other).toHaveAttribute('aria-expanded', 'true')
    const base = page.locator('.changes .state').getByRole('textbox', { name: 'Base' })
    await expect(base).toBeFocused()
    await base.fill('HEAD~1')
    await page.getByRole('button', { name: 'Compare', exact: true }).click()
    await expect(page.locator('.since-head .against')).toHaveText('Since HEAD~1')
    await expect(page.getByRole('button', { name: '1 commit' })).toBeVisible()
    await expect(page.locator('.file .path')).toHaveText(['parse.go'])
    // The keyboard is on the way to compare with another, which the list now shows.
    await expect(other).toBeFocused()
  })
})

test('keeps the comment being written in sight under its file and over the dock, at the code, and discards what waits once asked', async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    const wide = `\tvar sink = []string{${Array.from({ length: 24 }, (_, i) => `"term${i}"`).join(', ')}}`
    const body = Array.from({ length: 60 }, (_, i) => `func F${i}() {}`).join('\n')
    writeFileSync(join(dir, 'parse.go'), `package parse\n\nfunc Parse() {\n${wide}\n}\n\n${body}\n`)
    await paired(page)
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: /parse\.go/ }).click()
    // A line wider than the phone wraps, and nothing scrolls sideways.
    const long = page.locator('.patch .line', { hasText: 'term23' })
    await expect(long).toBeVisible()
    expect((await long.boundingBox())?.height ?? 0).toBeGreaterThan(40)
    const sideways = await page.evaluate(() =>
      [...document.querySelectorAll('.scroll, .patch')].some((e) => e.scrollWidth > e.clientWidth + 1),
    )
    expect(sideways).toBe(false)
    // The box a comment is written in comes into sight whole, above the
    // dock, its edge at the code's.
    const line = page.locator('.patch .line.added', { hasText: 'func F59() {}' })
    await line.click()
    const add = page.getByRole('button', { name: 'Add' })
    const field = page.getByRole('textbox', { name: 'Comment' })
    await expect(field).toBeFocused()
    const dock = await page.locator('.dock').boundingBox()
    const box = await add.boundingBox()
    expect(box && dock && box.y + box.height <= dock.y).toBe(true)
    const code = (await line.locator('.code').boundingBox())?.x ?? -1
    expect(Math.abs(((await page.locator('.say').boundingBox())?.x ?? 0) - code)).toBeLessThan(1)
    await expect(add).toBeDisabled()
    // Added from the keyboard, it is a note at the code, and the keyboard is
    // back on its line.
    await field.fill('one is enough')
    await field.press('Control+Enter')
    await expect(page.locator('.put')).toContainText('1 comment')
    const note = page.locator('.patch .comment')
    await expect(note).toHaveText('one is enough')
    expect(Math.abs(((await note.boundingBox())?.x ?? 0) - code)).toBeLessThan(1)
    await expect(line).toBeFocused()
    // A keyboard on the screen takes half of it while another is written:
    // the comment that waits steps aside, and the box shows whole between
    // its file's row and the dock.
    const size = page.viewportSize() ?? { width: 390, height: 844 }
    await page.setViewportSize({ width: size.width, height: 460 })
    const next = page.locator('.patch .line.added', { hasText: 'func F57() {}' })
    await next.click()
    await expect(field).toBeFocused()
    const fits = async () => {
      const row = await page.locator('.files > .open > .file').boundingBox()
      const at = await field.boundingBox()
      const last = await add.boundingBox()
      const foot = await page.locator('.dock').boundingBox()
      return (
        !!row && !!at && !!last && !!foot && at.y >= row.y + row.height - 0.5 && last.y + last.height <= foot.y + 0.5
      )
    }
    await expect.poll(fits).toBe(true)
    expect(await page.locator('.put').evaluate((e) => getComputedStyle(e).position)).toBe('relative')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(next).toBeFocused()
    await page.setViewportSize(size)
    // Discarding what waits asks first, the keyboard on Keep.
    await page.getByRole('button', { name: 'Discard' }).click()
    await expect(page.locator('.put')).toContainText('The comment goes for good.')
    await expect(page.getByRole('button', { name: 'Keep' })).toBeFocused()
    await page.getByRole('button', { name: 'Keep' }).click()
    await expect(page.locator('.put')).toContainText('1 comment')
    await expect(page.getByRole('button', { name: 'Discard' })).toBeFocused()
    await page.getByRole('button', { name: 'Discard' }).click()
    await page.getByRole('button', { name: 'Discard' }).click()
    await expect(page.locator('.put')).toHaveCount(0)
    await expect(note).toHaveCount(0)
  })
})

test('lines up code indented by tabs with code indented by spaces, and hangs what wraps two columns in', async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    const long = 'then code that runs on long enough to wrap at the width of a phone screen'
    const text = ['\tone tab', '    four spaces', '\t\ttwo tabs', '        eight spaces']
    writeFileSync(join(dir, 'indent.go'), [...text, `\tx := 1 // ${long}`, `    y := 2 // ${long}`, ''].join('\n'))
    await paired(page)
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    await page.getByRole('button', { name: /indent\.go/ }).click()
    const codes = page.locator('.patch .line .code')
    await expect(codes).toHaveCount(6)
    // Where each line begins and where its code begins, and each of the
    // lines it takes on the screen. A column is measured from where spaces
    // put the code, as the eye reads one: one glyph's own box is not one in
    // every engine.
    const shown = await codes.evaluateAll((all) =>
      all.map((code) => {
        const text = code.firstChild as Text
        const at = text.data.search(/\S/)
        const range = document.createRange()
        const leftOf = (i: number) => {
          range.setStart(text, i)
          range.setEnd(text, i + 1)
          return range.getBoundingClientRect().left
        }
        range.setStart(text, at)
        range.setEnd(text, text.data.length)
        const starts = new Map<number, number>()
        for (const r of range.getClientRects()) {
          if (!r.width) continue
          const y = Math.round(r.top)
          starts.set(y, Math.min(starts.get(y) ?? r.left, r.left))
        }
        return {
          edge: leftOf(0),
          left: leftOf(at),
          lines: [...starts.keys()].sort((a, b) => a - b).map((y) => starts.get(y) ?? 0),
        }
      }),
    )
    const [tab, four, tabs, eight, x, y] = shown
    if (!tab || !four || !tabs || !eight || !x || !y) throw new Error('lines missing')
    const column = (eight.left - eight.edge) / 8
    expect(column).toBeGreaterThan(0)
    expect(Math.abs(tab.left - four.left)).toBeLessThan(0.5)
    expect(Math.abs(tabs.left - eight.left)).toBeLessThan(0.5)
    // What wraps hangs two columns in, not one or three: the hang is set in
    // the font's ch, which an engine may round apart from the spaces' advance
    // by a little, never by a column's quarter.
    for (const wrapped of [x, y]) {
      expect(wrapped.lines.length).toBeGreaterThan(1)
      expect(Math.abs((wrapped.lines[1] ?? 0) - wrapped.left - 2 * column)).toBeLessThan(column / 4)
    }
    expect(Math.abs(x.left - y.left)).toBeLessThan(0.5)
  })
})

test('says why a patch shows no line, and of a new file only what its row does not say', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(api, async (dir, git) => {
    // parse.go as main has it again, after a commit of the branch changed it.
    git('checkout', '-q', '-b', 'feat/parse')
    git('commit', '-q', '-a', '-m', 'feat: parse')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n')
    writeFileSync(join(dir, 'empty.go'), '')
    writeFileSync(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]))
    writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\necho\n', { mode: 0o755 })
    await paired(page)
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    const why = async (file: RegExp, said: string) => {
      const row = page.getByRole('button', { name: file })
      await row.click()
      await expect(page.locator('.patch .nothing')).toHaveText(said)
      await row.click()
    }
    await expect(page.getByRole('button', { name: /parse\.go/ }).locator('.status')).toHaveText('=')
    await why(/parse\.go/, 'Nothing of it differs from main now.')
    await why(/empty\.go/, 'It is empty.')
    await why(/logo\.png/, 'tmag shows no lines of a binary file.')
    const run = page.getByRole('button', { name: /run\.sh/ })
    await run.click()
    await expect(page.locator('.patch .line.meta')).toHaveText(['new file mode 100755'])
    await expect(page.locator('.patch .line.added')).toHaveCount(2)
  })
})

test('names a file a merge left unresolved', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(api, async (dir, git) => {
    git('commit', '-q', '-a', '-m', 'feat: parse')
    git('checkout', '-q', '-b', 'side', 'HEAD~1')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n\nfunc Side() {}\n')
    git('commit', '-q', '-a', '-m', 'feat: side')
    git('checkout', '-q', 'main')
    expect(() => git('merge', '-q', 'side')).toThrow()
    await paired(page)
    // As a tmag that compares only with HEAD answers, while asked to.
    let head = false
    await page.route(
      (url) => url.pathname === '/v2/changes' && !url.searchParams.has('file'),
      async (route) => {
        const res = await route.fetch()
        const doc = await res.json()
        if (head && doc.changes) {
          delete doc.changes.base
          for (const f of doc.changes.files) delete f.since
        }
        await route.fulfill({ response: res, json: doc })
      },
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    const parse = page.getByRole('button', { name: /parse\.go/ })
    await expect(parse.locator('.tag')).toHaveText('unmerged')
    head = true
    await page.reload()
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(parse.locator('.status')).toHaveText('U')
    await expect(parse).toHaveAccessibleName(/^unmerged parse\.go/)
  })
})

test('reads again only what reading again may get past, and says in its words why tmag shows nothing', async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    await paired(page)
    let list: 'repository' | '' = 'repository'
    let patch: 'large' | 'busy' | '' = 'large'
    const fail = (status: number, code: string, message: string) => ({
      status,
      json: { schema: 'tmag/v2', error: { code, message } },
    })
    await page.route(
      (url) => url.pathname === '/v2/changes',
      (route) => {
        const how = new URL(route.request().url()).searchParams.has('file') ? patch : list
        if (how === 'repository') return route.fulfill(fail(422, 'no_repository', `no git repository: ${dir}`))
        if (how === 'large')
          return route.fulfill(fail(422, 'no_patch', 'no patch: parse.go is larger than the 8388608 bytes tmag reads'))
        if (how === 'busy') return route.fulfill(fail(503, 'backend', 'not now'))
        return route.continue()
      },
    )
    await open(page, api)
    await page.getByRole('button', { name: 'Changes' }).click()
    // A directory in no repository: nothing failed, and nothing to read again.
    await expect(page.locator('.changes .state-title')).toHaveText('No changes to show')
    await expect(page.locator('.changes .state-body')).toHaveText('Its directory is in no git repository.')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Read again' })).toHaveCount(0)
    list = ''
    person(`tmag send ${api.session} 'look again'`)
    // A file larger than tmag reads.
    const parse = page.getByRole('button', { name: /parse\.go/ })
    await parse.click()
    await expect(page.locator('.files .muted')).toHaveText('No patch: parse.go is larger than the 8 MiB tmag reads.')
    await expect(page.getByRole('button', { name: 'Read again' })).toHaveCount(0)
    await parse.click()
    // A patch the computer did not give in time, read again.
    patch = 'busy'
    await parse.click()
    await expect(page.locator('.files .unread .notice-text')).toHaveText('Its patch was not read: not now.')
    patch = ''
    await page.locator('.files .unread').getByRole('button', { name: 'Read again' }).click()
    await expect(page.locator('.patch .line.added')).toHaveCount(2)
    // What was read stays when tmag refuses to read it again.
    await idle(api)
    list = 'repository'
    person(`tmag send ${api.session} 'look again'`)
    await expect(page.locator('.changes > .stale')).toHaveText(
      'Not read again: Its directory is in no git repository. It shows what was read before.',
    )
    await expect(page.locator('.changes > .stale').getByRole('button')).toHaveCount(0)
    await expect(parse).toBeVisible()
  })
})

test('goes on to what waits on the person, and answers a permission from the inbox', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  person(`tmag send ${web.session} 'ended unseen'`)
  await expect(row(page, web)).toHaveClass(/done/, { timeout: 15_000 })
  await expect(page.getByRole('region', { name: 'Needs you' })).toContainText('web')
  await expect(row(page, web).locator('.said')).toHaveText('answered: ended unseen')
  await tap(page, api)
  await prompt(page, 'block')
  await expect(page.locator('.card')).toBeVisible()
  // The session that waits next opens in place of this one: back still goes to the inbox.
  await page.getByRole('link', { name: 'Next that waits on you, of 1' }).click()
  await expect(page.locator('header .name')).toHaveText('web')
  await expect(page.locator('.reply').last()).toHaveText('answered: ended unseen')
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
  await expect(row(page, web)).not.toHaveClass(/done/)
  // A permission shows what it would do, and takes its answer there.
  const asks = row(page, api)
  await expect(asks.locator('.ask')).toHaveText('Allow Bash?')
  await expect(asks.locator('.asks code')).toHaveText('date')
  // What it asks reads as a line of text, not a third bold line under the
  // name and its state.
  const ask = await asks.locator('.ask').evaluate((e) => {
    const s = getComputedStyle(e)
    return [s.fontSize, s.lineHeight, s.fontWeight, s.color]
  })
  const ink = await asks.locator('.name').evaluate((e) => getComputedStyle(e).color)
  expect(ask).toEqual(['14px', '20px', '400', ink])
  await expect(page).toHaveTitle('(1) tmag')
  await asks.getByRole('button', { name: 'Allow' }).click()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Allowed api')
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await expect(asks.locator('.asks')).toHaveCount(0)
  await expect(page).toHaveTitle(/^(\(1\) )?tmag$/)
})

test('lists what asks the longest waiting first, and goes on to it in that order, then to what ended unseen', async ({
  page,
}) => {
  await paired(page, '', 'two')
  await page.goto('/')
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  person(`tmag send ${web.session} 'ended unseen'`)
  await expect(row(page, web)).toHaveClass(/done/, { timeout: 15_000 })
  // The second computer's agent asks first, and the first's a second
  // later: tmag says since when to the second.
  person(`tmag send ${ops.session} block`, 'two')
  await expect(row(page, ops)).toHaveClass(/blocked/, { timeout: 15_000 })
  await expect.poll(() => Date.now() - Date.parse(session(ops)?.since ?? '')).toBeGreaterThan(1_000)
  person(`tmag send ${api.session} block`)
  await expect(row(page, api)).toHaveClass(/blocked/, { timeout: 15_000 })
  const waits = page.getByRole('region', { name: 'Needs you' }).locator('li.row .line1 .name')
  await expect(waits).toHaveText(['ops', 'api', 'web'])
  // Next follows the list: from what asked first to what asked after it.
  await tap(page, ops)
  await page.getByRole('link', { name: /^Next that waits on you/ }).click()
  await expect(page.locator('header .name')).toHaveText('api')
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await open(page, ops)
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(ops).at(-1)).toBe('hook:allow')
})

test('gives a prompt, and paper, their fill from the first frame they show in', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await expect(page.locator('.timeline')).toBeVisible()
  // The fill of each prompt and each paper as it comes into the page,
  // before Axiom paints its own.
  await page.evaluate(() => {
    const fills: string[] = []
    Object.assign(window, { fills })
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n instanceof HTMLElement)
            for (const e of [n, ...n.querySelectorAll('.prompt, .paper')])
              if (e.matches('.prompt:not(.sent, .from), .paper'))
                fills.push(
                  `${e.classList.contains('paper') ? 'paper' : 'prompt'} ${getComputedStyle(e).backgroundColor}`,
                )
    }).observe(document.body, { childList: true, subtree: true })
  })
  const fills = () => page.evaluate(() => (window as unknown as { fills: string[] }).fills)
  await prompt(page, 'block')
  await expect(page.locator('.card')).toBeVisible()
  await expect.poll(fills).toContain('prompt rgba(0, 0, 0, 0.05)')
  expect(await fills()).toContain('paper rgb(255, 255, 255)')
  expect(await fills()).not.toContain('prompt rgba(0, 0, 0, 0)')
  expect(await fills()).not.toContain('paper rgba(0, 0, 0, 0)')
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('shows sessions by project, and starts another agent in one', async ({ page }) => {
  await paired(page, '', 'two')
  await page.goto('/')
  const project = page.getByRole('region', { name: 'api' })
  await expect(project.locator('li.row')).toHaveCount(1)
  await expect(project.locator('.row .name')).toHaveText('Claude Code')
  await expect(page.getByRole('region', { name: 'ops' })).toContainText('two')
  if (!serves('start')) return
  await project.getByRole('link', { name: 'New agent in api' }).click()
  await expect(page.getByRole('heading', { name: 'New agent' })).toBeVisible()
  await expect(picked(page)).toContainText(session(api)?.cwd ?? '')
  await expect(page.getByRole('radio', { name: 'Claude Code' })).toBeChecked()
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
})

test('keeps projects in their places, by name on each computer, whatever their agents do', async ({ page }) => {
  await paired(page, '', 'two')
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'ops' })).toBeVisible()
  const names = () =>
    page.locator('section.project').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label') ?? ''))
  // Each computer's, in the order the page works with them, by name.
  const before = await names()
  const here = before.slice(0, before.indexOf('ops'))
  expect(here).toEqual([...here].sort((a, b) => a.localeCompare(b)))
  expect(here).toEqual(expect.arrayContaining(['api', 'docs', 'web']))
  expect(before.slice(before.indexOf('ops'))).toEqual(['ops'])
  // One whose agent works keeps its place. One whose only session waits on
  // the person has nothing to list under what waits, and comes back to its
  // place once it waits no more: asked, answered, and its turn seen.
  person(`tmag send ${web.session} 'sleep on a long task'`)
  await expect(row(page, web)).toHaveClass(/working/, { timeout: 15_000 })
  try {
    person(`tmag send ${api.session} block`)
    await expect(row(page, api)).toHaveClass(/blocked/, { timeout: 15_000 })
    expect(await names()).toEqual(before.filter((n) => n !== 'api'))
    await row(page, api).getByRole('button', { name: 'Allow' }).click()
    await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
    await expect(row(page, api)).toHaveClass(/done/, { timeout: 15_000 })
    await row(page, api).getByRole('button', { name: 'Seen' }).click()
    await expect.poll(names).toEqual(before)
  } finally {
    tmux('send-keys', '-t', paneOf(web).id, '/end', 'Enter')
  }
})

test('counts what waits in a project in the colour of asks only while something there asks', async ({ page }) => {
  // Another agent works in api's project, which keeps it listed while api waits.
  const beside = await another('beside', '0f100000-0000-7000-8000-00000000001f', {}, session(api)?.cwd)
  try {
    await paired(page)
    await page.goto('/')
    const project = page.getByRole('region', { name: 'api' })
    const badge = project.locator('.project-head .badge')
    const fill = () => badge.evaluate((e) => getComputedStyle(e).backgroundColor)
    await expect(project.locator('li.row')).toHaveCount(2)
    await expect(badge).toHaveCount(0)
    // A turn that ended unseen counts in the accent, as the inbox counts it,
    // its row among what waits on the person.
    person(`tmag send ${api.session} 'done while away'`)
    await expect(badge).toHaveText('1', { timeout: 15_000 })
    await expect.poll(fill).toBe('rgb(63, 81, 181)')
    await expect(page.getByRole('region', { name: 'Needs you' }).locator(row(page, api))).toHaveCount(1)
    await expect(project.locator('li.row')).toHaveCount(1)
    // One that asks counts in pink.
    person(`tmag send ${api.session} block`)
    await expect(row(page, api)).toHaveClass(/blocked/, { timeout: 15_000 })
    await expect(badge).toHaveText('1')
    await expect.poll(fill).toBe('rgb(216, 27, 96)')
    await row(page, api).getByRole('button', { name: 'Allow' }).click()
    await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  } finally {
    beside.stop()
  }
})

test('marks what waits and what works in their fills on a light page and in their inks on a dark one', async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  person(`tmag send ${web.session} 'ended unseen'`)
  await expect(row(page, web)).toHaveClass(/done/, { timeout: 15_000 })
  person(`tmag send ${api.session} block`)
  await expect(row(page, api)).toHaveClass(/blocked/, { timeout: 15_000 })
  person(`tmag send ${docs.session} 'sleep while its dot is read'`)
  await expect(row(page, docs)).toHaveClass(/working/, { timeout: 15_000 })
  const dots = () =>
    Promise.all(
      [web, api, docs].map((a) =>
        row(page, a)
          .locator('.row-link')
          .evaluate((e) => getComputedStyle(e, '::before').backgroundColor),
      ),
    )
  expect(await dots()).toEqual(['rgb(63, 81, 181)', 'rgb(216, 27, 96)', 'rgb(0, 131, 143)'])
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await dots()).toEqual(['rgb(159, 168, 218)', 'rgb(244, 143, 177)', 'rgb(77, 208, 225)'])
  // What asks on paper carries its dot in the same ink.
  await tap(page, api)
  const card = page.locator('.card')
  await expect(card).toBeVisible()
  expect(await card.locator('.group-name').evaluate((e) => getComputedStyle(e, '::before').backgroundColor)).toBe(
    'rgb(244, 143, 177)',
  )
  await card.getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  tmux('send-keys', '-t', paneOf(docs).id, '/end', 'Enter')
  await expect.poll(() => session(docs)?.state).toBe('idle')
})

test('offers a new agent and the places agents ran in where none runs, as a button and rows', async ({ page }) => {
  test.skip(!serves('dirs') || !serves('start'), 'tmag lists directories after 0.8.0')
  await quiet(page)
  await paired(page)
  await page.goto('/')
  const empty = page.locator('.state.first')
  await expect(empty.locator('.state-title')).toHaveText('No agent is running')
  // The one thing to do there, the size of a finger, under what the screen says.
  const start = empty.getByRole('link', { name: 'New agent' })
  const button = await start.boundingBox()
  const words = await empty.locator('.state-body').boundingBox()
  expect(button?.height).toBeGreaterThanOrEqual(44)
  expect(button?.width).toBeGreaterThanOrEqual(44)
  expect(button?.y ?? 0).toBeGreaterThanOrEqual((words?.y ?? 0) + (words?.height ?? 0))
  await expect(start).toHaveAttribute('href', '#/start')
  // The places are rows between hairlines, in no fill of colour, nothing
  // in them under 12 px.
  const places = page.getByRole('region', { name: 'Recent' }).getByRole('link')
  await expect(places.first()).toBeVisible()
  for (const place of await places.all()) {
    expect((await place.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    const look = await place.evaluate((el) => ({
      fill: getComputedStyle(el).backgroundColor,
      smallest: Math.min(
        ...[el, ...el.querySelectorAll('*')].map((e) => Number.parseFloat(getComputedStyle(e).fontSize)),
      ),
    }))
    expect(look.fill).toBe('rgba(0, 0, 0, 0)')
    expect(look.smallest).toBeGreaterThanOrEqual(12)
  }
})

test('starts an agent again from the row of a place where none runs now', async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  // A place outside the agents' directories, which other tests list.
  const lab = join(process.env.TMAG_E2E_DIR ?? '', 'lab')
  mkdirSync(lab, { recursive: true })
  const sid = '0f000000-0000-7000-8000-00000000000f'
  const started = startable({ FAKE_SESSION: sid, FAKE_HOOKS: '1' })
  try {
    await paired(page)
    await page.goto(`/#/start/${encodeURIComponent(lab)}`)
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`#/s/${sid}$`), { timeout: 30_000 })
  } finally {
    started.stop()
  }
  await page.goto('/')
  const place = page.getByRole('region', { name: 'Recent' }).getByRole('link', { name: /^lab: new agent in .*\/lab$/ })
  await expect(place.locator('.folder-name')).toHaveText('lab', { timeout: 15_000 })
  await place.click()
  await expect(page.getByRole('heading', { name: 'New agent' })).toBeVisible()
  await expect(picked(page)).toContainText(lab)
})

test('chooses where to start from where agents ran and the directories a path completes in', async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  const cwd = session(api)?.cwd ?? ''
  const work = cwd.slice(0, cwd.lastIndexOf('/'))
  // What is typed is read as a directory after a pause, held here to see
  // the picker meanwhile.
  const check = hold()
  await page.route(
    (url) => url.pathname === '/v2/dirs' && url.searchParams.get('dir') === `${work}/d`,
    async (route) => {
      await check.held
      await route.continue()
    },
  )
  await startIn(page, api)
  // Opened from the keyboard, the picker takes what is typed next.
  await picked(page).focus()
  await page.keyboard.press('Enter')
  const box = page.getByRole('textbox', { name: 'Directory' })
  await expect(box).toBeFocused()
  // What it offers first is where agents ran lately.
  await expect(page.locator('.recent')).toContainText(cwd)
  const use = page.getByRole('button', { name: 'Use this directory' })
  await expect(use).toBeEnabled()
  // Up goes above the directory chosen, to the ones beside it.
  await page.getByRole('button', { name: 'Up one level' }).click()
  await expect(box).toHaveValue(`${work}/`)
  const listed = page.locator('.browse .folder')
  await expect(listed).toHaveText(['api', 'docs', 'ops', 'web'])
  // The start of a name is no directory, and says nothing of it while it
  // completes; what it completes stays where it is while the computer says
  // what the path is.
  await box.fill(`${work}/d`)
  await expect(listed).toHaveText(['docs'])
  await expect(use).toBeDisabled()
  const aimed = await listed.first().boundingBox()
  const said = page.waitForResponse((r) => new URL(r.url()).searchParams.get('dir') === `${work}/d`)
  check.go()
  await said
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await listed.first().boundingBox()).toEqual(aimed)
  await expect(use).toBeDisabled()
  await expect(page.locator('.picker')).not.toContainText('No directory has this path.')
  await box.fill(`${work}/`)
  await page.locator('.browse').getByRole('button', { name: 'api', exact: true }).click()
  await expect(box).toHaveValue(`${cwd}/`)
  await page.getByRole('button', { name: 'Up one level' }).click()
  await expect(box).toHaveValue(`${work}/`)
  // Enter uses the directory typed and starts nothing; the person is back on its row.
  await box.fill(cwd)
  await box.press('Enter')
  await expect(picked(page)).toContainText('api')
  await expect(picked(page)).toBeFocused()
  await expect(page.getByRole('heading', { name: 'New agent' })).toBeVisible()
  // On a path the computer has yet to say is a directory, Enter uses it once it says so.
  const web = hold()
  await page.route(
    (url) => url.pathname === '/v2/dirs' && url.searchParams.get('dir') === `${work}/web`,
    async (route) => {
      await web.held
      await route.continue()
    },
  )
  await picked(page).click()
  await box.fill(`${work}/web`)
  await box.press('Enter')
  await expect(use).toBeDisabled()
  web.go()
  await expect(picked(page)).toHaveAttribute('aria-label', `Directory ${work}/web, change it`)
  // A directory tmag lists only part of may hold what it does not list.
  await page.route(
    (url) => url.pathname === '/v2/dirs' && url.searchParams.get('dir') === '/big',
    (route) =>
      route.fulfill({ json: { schema: 'tmag/v2', dir: { path: '/big', parent: '/', dirs: [], truncated: true } } }),
  )
  await picked(page).click()
  await box.fill('/big/x')
  await expect(page.locator('.browse .none')).toContainText('it lists only part of a directory this large')
  // One tmag cannot read says why, and is not used.
  await page.route(
    (url) => url.pathname === '/v2/dirs' && url.searchParams.get('dir') === '/locked',
    (route) =>
      route.fulfill({
        status: 422,
        json: { schema: 'tmag/v2', error: { code: 'error', message: 'open /locked: permission denied' } },
      }),
  )
  await box.fill('/locked/')
  await expect(page.locator('.browse .notice.danger')).toHaveText('open /locked: permission denied')
  await expect(use).toBeDisabled()
  // A path that names no directory starts nothing, and says so once.
  await box.fill(`${work}/nowhere`)
  await expect(page.locator('.picker')).toContainText('No directory has this path.')
  await expect(listed).toHaveCount(0)
  await expect(page.locator('.browse .none')).toHaveCount(0)
  await expect(use).toBeDisabled()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(`${work}/nowhere`)
  await expect(page.getByRole('alert')).toContainText('is no')
  // It takes the person to the path, and leaves once they mend it.
  await expect(box).toBeFocused()
  await box.press('Backspace')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('names the places agents ran by project and branch, and tells alike ones apart by their paths', async ({
  page,
}) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  const repo = { top: '/home/me/src/api', main: '/home/me/src/api', branch: 'main' }
  const tree = `${repo.top}/.worktrees/search`
  const long = '/home/me/src/a-directory-whose-name-runs-on-longer-than-a-phone-is-wide/notes'
  await placesAs(page, (places) => ({
    ...places,
    home: '/home/me',
    recent: [
      { dir: repo.top, at: '2026-11-30T03:00:00Z', repo },
      { dir: tree, at: '2026-11-30T02:00:00Z', repo: { ...repo, top: tree, branch: 'feat/search' } },
      { dir: '/home/me/archive/api', at: '2026-11-30T01:00:00Z' },
      { dir: long, at: '2026-11-30T00:00:00Z' },
    ],
  }))
  await page.goto('/#/start')
  await picked(page).click()
  const rows = page.locator('.recent .folder')
  await expect(rows.locator('.folder-name')).toHaveText(['api', 'api', 'api', 'notes'])
  // A worktree is named by its branch, as its project's other places are.
  await expect(rows.nth(0).locator('.place')).toHaveText('main')
  await expect(rows.nth(1).locator('.place')).toHaveText('feat/search')
  // Of places that name alike, each shows what tells it from the others; a
  // long path, whole, keeps its end in sight and runs past no edge.
  await expect(rows.locator('.folder-path')).toHaveText([
    '…/src/api',
    '…/search',
    '…/archive/api',
    long.replace('/home/me', '~'),
  ])
  const sideways = () =>
    page.evaluate(() => {
      const scroll = document.querySelector('main.scroll') as HTMLElement
      const root = document.documentElement
      return scroll.scrollWidth > scroll.clientWidth || root.scrollWidth > root.clientWidth
    })
  expect(await sideways()).toBe(false)
  // A place picked is the one used.
  await rows.nth(1).click()
  await expect(picked(page)).toHaveAttribute('aria-label', `Directory ${tree}, change it`)
  await expect(picked(page).locator('.place')).toHaveText('feat/search')
  expect(await sideways()).toBe(false)
})

test('offers the agents the computer has and its templates, and starts none it lacks', async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  const places = hold()
  await placesAs(
    page,
    (places) => ({
      ...places,
      agents: [
        { name: 'claude', resume: false },
        { name: 'pi', resume: false },
      ],
      templates: [
        { name: 'review', agent: 'claude' },
        { name: 'gone', agent: 'omp', missing: true },
      ],
    }),
    places.held,
  )
  await startIn(page, docs)
  // Until the computer says which agents it has, it names none, and starts none.
  const start = page.getByRole('button', { name: 'Start', exact: true })
  await expect(page.locator('.choice.bones')).toHaveCount(2)
  await expect(page.getByRole('radio')).toHaveCount(0)
  await expect(start).toBeDisabled()
  places.go()
  await expect(page.getByRole('radio', { name: 'Pi', exact: true })).toBeChecked()
  await expect(start).toBeEnabled()
  await expect(page.getByRole('radio', { name: 'Claude Code', exact: true })).not.toBeChecked()
  await expect(page.getByRole('radio', { name: 'Codex', exact: true })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: 'oh-my-pi', exact: true })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: 'review · Claude Code' })).toBeEnabled()
  // A template whose program the computer lacks shows, says which, and cannot be chosen.
  const gone = page.getByRole('radio', { name: 'gone · oh-my-pi' })
  await expect(gone).toBeDisabled()
  await expect(gone).toHaveAccessibleDescription('needs oh-my-pi')
  await expect(page.getByRole('checkbox', { name: 'Pick a conversation to resume' })).toHaveCount(0)
  // On a phone, Start is as wide as the sheet.
  const box = await start.boundingBox()
  const form = await page.locator('form.start-form').boundingBox()
  expect(Math.abs((box?.width ?? 0) - (form?.width ?? -1))).toBeLessThan(1)
  // A computer that has none of them says so, and starts only a template.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await placesAs(page, (places) => ({ ...places, agents: [], templates: [{ name: 'review', agent: 'claude' }] }))
  await page.reload()
  await expect(page.locator('.notice')).toHaveText(
    'None of Claude Code, Codex, Pi or oh-my-pi is on the PATH tmag runs with on localhost.',
  )
  await expect(page.getByRole('radio')).toHaveCount(1)
  await expect(start).toBeDisabled()
  await choose(page, 'review · Claude Code')
  await expect(start).toBeEnabled()
  // An older tmag says not which agents it has: every one is offered, and none resumes.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await placesAs(page, ({ agents: _, ...older }) => older)
  await page.reload()
  for (const name of ['Claude Code', 'Codex', 'Pi', 'oh-my-pi'])
    await expect(page.getByRole('radio', { name, exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Pick a conversation to resume' })).toHaveCount(0)
})

test('offers to resume through a template that resumes, though the computer lacks its agent by name', async ({
  page,
}) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  await placesAs(page, (places) => ({
    ...places,
    agents: [],
    templates: [
      { name: 'special', agent: 'pi', resume: true },
      { name: 'plain', agent: 'claude', resume: false },
    ],
  }))
  await startIn(page, docs)
  const resume = page.getByRole('checkbox', { name: 'Pick a conversation to resume' })
  await choose(page, 'special · Pi')
  await expect(resume).toBeVisible()
  await choose(page, 'plain · Claude Code')
  await expect(resume).toHaveCount(0)
})

test("says in tmag's words why a start left no agent running", async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  // The computer had oh-my-pi when the sheet asked, and lacks it as it starts.
  await placesAs(page, (places) => ({
    ...places,
    agents: [
      { name: 'pi', resume: false },
      { name: 'omp', resume: false },
    ],
  }))
  let refused = {
    status: 400,
    error: { code: 'usage', message: 'usage: omp is not on the PATH tmag runs with, the one the window it opens gets' },
  }
  await page.route(
    (url) => url.pathname === '/v2/act',
    (route) => route.fulfill({ status: refused.status, json: { schema: 'tmag/v2', error: refused.error } }),
  )
  await startIn(page, docs)
  await choose(page, 'oh-my-pi')
  const start = page.getByRole('button', { name: 'Start', exact: true })
  await start.click()
  await expect(page.getByRole('alert')).toHaveText(
    'Not started: omp is not on the PATH tmag runs with, the one the window it opens gets',
  )
  // An agent that exits at once takes its window with it: nothing runs.
  refused = {
    status: 422,
    error: { code: 'error', message: 'omp started in %9, and its window closed before it showed a session' },
  }
  await start.click()
  await expect(page.getByRole('alert')).toHaveText(
    'omp started in %9, and its window closed before it showed a session',
  )
  // An older tmag found no session in a window that closed at once.
  refused = { status: 422, error: { code: 'not_found', message: 'no such agent: pane %11 is gone' } }
  await start.click()
  await expect(page.getByRole('alert')).toHaveText('no such agent: pane %11 is gone')
})

test('resumes a conversation of an agent on its own screen, where the person picks it', async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  const cwd = session(docs)?.cwd ?? ''
  const pane = paneOf(docs)
  await placesAs(page, (places) => ({
    ...places,
    agents: ['claude', 'codex', 'pi'].map((name) => ({ name, resume: true })),
    templates: [{ name: 'review', agent: 'claude' }],
  }))
  // Its directory is a repository's, where a worktree is offered.
  await page.route(
    (url) => url.pathname === '/v2/dirs' && url.searchParams.get('dir') === cwd,
    (route) =>
      route.fulfill({
        json: { schema: 'tmag/v2', dir: { path: cwd, repo: { top: cwd, main: cwd, branch: 'main' }, dirs: [] } },
      }),
  )
  // The first resume is refused, as of a program the computer lacks; the next opens the picker.
  const asked: unknown[] = []
  await page.route(
    (url) => url.pathname === '/v2/act',
    (route) => {
      asked.push(route.request().postDataJSON())
      return asked.length === 1
        ? route.fulfill({
            status: 400,
            json: {
              schema: 'tmag/v2',
              error: { code: 'usage', message: 'usage: claude is not on the PATH tmag runs with' },
            },
          })
        : route.fulfill({ json: { schema: 'tmag/v2', seq: 1, pane, dir: cwd, resume: true } })
    },
  )
  await startIn(page, docs)
  await page.getByRole('textbox', { name: 'Prompt' }).fill('for a new conversation')
  // What the person must mend takes them to it, and leaves once they do.
  const worktree = page.getByRole('checkbox', { name: 'In a worktree of its own' })
  const branch = page.getByRole('textbox', { name: 'Branch' })
  await worktree.check()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Name the branch its worktree is for.')
  await expect(branch).toBeFocused()
  await branch.fill('feat/resume')
  await expect(page.getByRole('alert')).toHaveCount(0)
  // A template resumes as its agent does.
  const resume = page.getByRole('checkbox', { name: 'Pick a conversation to resume' })
  await expect(resume).toBeVisible()
  await choose(page, 'review · Claude Code')
  await expect(resume).toBeVisible()
  // Asked for, it takes no prompt and no worktree, says why, and stays under the finger.
  const under = await resume.boundingBox()
  await resume.check()
  expect(await resume.boundingBox()).toEqual(under)
  await expect(page.getByRole('textbox', { name: 'Prompt' })).toHaveCount(0)
  await expect(worktree).toBeDisabled()
  await expect(branch).toBeDisabled()
  await expect(page.locator('.start-hint').last()).toHaveText(
    'Claude Code lists its conversations on its screen, which opens next: pick one there. A resume takes no first prompt or worktree.',
  )
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Not started: claude is not on the PATH tmag runs with')
  expect(asked[0]).toEqual({ verb: 'start', template: 'review', dir: cwd, resume: true })
  await choose(page, 'Pi')
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  // Its pane's screen opens, with keys to pick one there.
  await expect.poll(() => decodeURIComponent(new URL(page.url()).hash)).toBe(`#/p/${pane.server}:${pane.id}`)
  await expect(page.getByRole('heading', { name: basename(cwd) })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Escape' })).toBeVisible()
  expect(asked[1]).toEqual({ verb: 'start', agent: 'pi', dir: cwd, resume: true })
  // The prompt stays for the next agent the person starts.
  await startIn(page, docs)
  await expect(page.getByRole('textbox', { name: 'Prompt' })).toHaveValue('for a new conversation')
})

test('says where to pick the conversation of a resume the person left', async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  const cwd = session(docs)?.cwd ?? ''
  const pane = paneOf(docs)
  await placesAs(page, (places) => ({ ...places, agents: [{ name: 'pi', resume: true }] }))
  const opened = hold()
  await page.route(
    (url) => url.pathname === '/v2/act',
    async (route) => {
      await opened.held
      await route.fulfill({ json: { schema: 'tmag/v2', seq: 1, pane, dir: cwd, resume: true } })
    },
  )
  await startIn(page, docs)
  await page.getByRole('checkbox', { name: 'Pick a conversation to resume' }).check()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await back(page)
  await tap(page, api)
  opened.go()
  await expect(page.getByText('its conversations show on its screen, for you to pick one.')).toBeVisible()
  await page.getByRole('link', { name: 'Open its pane' }).click()
  await expect(page.getByRole('heading', { name: basename(cwd) })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
})

test("opens an agent's own picker of conversations, where the person picks one with keys", async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  const { places } = JSON.parse(person('tmag dirs --json'))
  test.skip(
    !places.agents?.some((a: Startable) => a.name === 'pi' && a.resume),
    "tmag opens an agent's own picker of conversations after 0.8.0",
  )
  const sid = '0f100000-0000-7000-8000-0000000000f1'
  const started = startable({ FAKE_SESSION: sid, FAKE_HOOKS: '1', FAKE_KEYS: '1' })
  let picker = ''
  try {
    await paired(page)
    await startIn(page, docs)
    await choose(page, 'Pi')
    await page.getByRole('checkbox', { name: 'Pick a conversation to resume' }).check()
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    // Its pane's screen opens on the agent's picker, which takes the person's keys.
    await expect(page).toHaveURL(/#\/p\//)
    picker = decodeURIComponent(new URL(page.url()).hash).split(':').pop() ?? ''
    await expect(page.getByText('Resume a session')).toBeVisible()
    await page.getByRole('button', { name: 'Enter', exact: true }).click()
    // The conversation picked shows as its session.
    await page.getByRole('link', { name: 'Open its session' }).click()
    await expect(page).toHaveURL(new RegExp(`#/s/${sid}$`))
  } finally {
    started.stop()
    // A picker never answered shows no session for stop to find.
    if (tmux('list-panes', '-a', '-F', '#{pane_id}').split('\n').includes(picker)) tmux('kill-pane', '-t', picker)
  }
})

test('opens the start sheet beside the sessions where there is room, Start at the right of it', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.getByRole('link', { name: 'New agent', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New agent' })).toBeVisible()
  // The sessions stay beside it, the way back to them.
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0)
  // Once the sheet has come in, Start ends where it does.
  await page
    .locator('.screen.start')
    .evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  const start = await page.getByRole('button', { name: 'Start', exact: true }).boundingBox()
  const form = await page.locator('form.start-form').boundingBox()
  expect(Math.round(start?.width ?? 0)).toBe(200)
  expect(Math.abs((start?.x ?? 0) + (start?.width ?? 0) - ((form?.x ?? 0) + (form?.width ?? 0)))).toBeLessThan(1)
})

test('answers a question from the list with its options, on the keyline right under it', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  person(`tmag send ${api.session} ask`)
  const asks = row(page, api)
  const question = asks.locator('.asks .ask')
  await expect(question).toHaveText('Pick a color')
  // The options are tinted buttons, whose boxes start on the keyline of the
  // row's words, the first right under the question.
  const red = await asks.getByRole('button', { name: 'red' }).boundingBox()
  const name = await asks.locator('.name').boundingBox()
  const asked = await question.boundingBox()
  const blue = await asks.getByRole('button', { name: 'blue' }).boundingBox()
  expect(Math.abs((red?.x ?? 0) - (name?.x ?? 0))).toBeLessThanOrEqual(1)
  expect((red?.y ?? 0) - ((asked?.y ?? 0) + (asked?.height ?? 0))).toBeCloseTo(4, 0)
  expect(blue?.x ?? 0).toBeGreaterThan((red?.x ?? 0) + (red?.width ?? 0))
  expect(blue?.y).toBeCloseTo(red?.y ?? 0, 0)
  await asks.getByRole('button', { name: 'blue' }).click()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Answered api: blue')
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow Pick a color=blue')
})

test('answers in the list only a command it shows in full, and opens anything else to answer there', async ({
  page,
}) => {
  await paired(page)
  // What the request asks besides a command the row does not show: the
  // change to a file, a time limit, a command's arguments one by one.
  let input: Record<string, unknown> = { file_path: '/src/parse.go', old_string: 'a', new_string: 'b' }
  await page.route(
    (url) => url.pathname === '/v2/request',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      doc.input = input
      await route.fulfill({ response: res, json: doc })
    },
  )
  await page.goto('/')
  person(`tmag send ${api.session} block`)
  const asks = row(page, api)
  await expect(asks.locator('.asks code')).toHaveText('/src/parse.go')
  await expect(asks.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  for (const other of [{ command: 'date', timeout: 600000 }, { command: ['date'] }]) {
    input = other
    await page.reload()
    await expect(asks.getByRole('link', { name: 'Review' })).toBeVisible()
    await expect(asks.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  }
  await asks.getByRole('link', { name: 'Review' }).click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/r/`))
  await page.locator('.card.focus').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('starts nothing on another computer than the one a link names', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/lab/start/${encodeURIComponent(session(api)?.cwd ?? '')}`)
  await expect(page.locator('main p.empty')).toContainText('This page does not work with a computer named lab.')
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add it' })).toBeVisible()
})

test('starts in the very directory its link names', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  // A sibling whose name ends in a space is another directory.
  const dir = `${session(api)?.cwd ?? ''} `
  mkdirSync(dir)
  try {
    let asked = ''
    await page.route(
      (url) => url.pathname === '/v2/act',
      (route) => {
        asked = route.request().postDataJSON().dir
        return route.fulfill({
          status: 409,
          json: { schema: 'tmag/v2', error: { code: 'refused:busy', message: 'not now' } },
        })
      },
    )
    await page.goto(`/#/start/${encodeURIComponent(dir)}`)
    await page.getByRole('textbox', { name: 'Prompt' }).fill('in the one with a space')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    expect(asked).toBe(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('keeps the directory it showed once the person acts on it, though the places come later', async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  await paired(page)
  // The person writes a prompt for it, or says to use it.
  for (const act of [
    () => page.getByRole('textbox', { name: 'Prompt' }).fill('for the directory it showed'),
    async () => {
      await picked(page).click()
      await page.getByRole('button', { name: 'Use this directory' }).click()
    },
  ]) {
    let release = () => {}
    const held = new Promise<void>((r) => {
      release = r
    })
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.route(
      (url) => url.pathname === '/v2/dirs' && !url.searchParams.has('dir'),
      async (route) => {
        await held
        await route.fulfill({
          json: {
            schema: 'tmag/v2',
            places: {
              home: '/home/me',
              recent: [{ dir: '/elsewhere', at: '2026-11-18T00:00:00Z' }],
              templates: [{ name: 'later', agent: 'claude' }],
            },
          },
        })
      },
    )
    await page.goto('/#/start')
    await page.reload()
    // Until the computer says where its agents ran, it starts nothing.
    await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeDisabled()
    await expect(picked(page)).toBeVisible()
    const shown = (await picked(page).getAttribute('aria-label')) ?? ''
    await act()
    release()
    // The places came: the template they name shows.
    await expect(page.getByRole('radio', { name: 'later · Claude Code' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeEnabled()
    await expect(picked(page)).toHaveAttribute('aria-label', shown)
    expect(shown).not.toContain('/elsewhere')
  }
})

test('keeps the computer it first showed, though another answers later', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page, '', 'two')
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      await held
      await route.continue()
    },
  )
  const asked: { path: string; dir: string }[] = []
  await page.route(
    (url) => url.pathname.endsWith('/v2/act'),
    (route) => {
      asked.push({ path: new URL(route.request().url()).pathname, dir: route.request().postDataJSON().dir })
      return route.fulfill({
        status: 409,
        json: { schema: 'tmag/v2', error: { code: 'refused:busy', message: 'not now' } },
      })
    },
  )
  await page.goto('/#/start')
  await expect(page.getByRole('radio', { name: 'two' })).toBeChecked()
  await picked(page).click()
  await page.getByRole('textbox', { name: 'Directory' }).fill(session(ops)?.cwd ?? '')
  release()
  await expect(page.getByRole('radio', { name: 'localhost' })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'two' })).toBeChecked()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(asked).toEqual([{ path: '/two/v2/act', dir: session(ops)?.cwd ?? '' }])
})

test('shows at the address it keeps what a link showed at another address of the same computer', async ({ page }) => {
  await paired(page)
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      await held
      await route.continue()
    },
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await page.goto(`/#/again/s/${api.session}`)
  await expect(page.locator('header .name')).toHaveText('api')
  await page.getByRole('textbox', { name: 'Message' }).fill('written at the other address')
  // The first address says which computer it is: the same one.
  release()
  await expect(page.getByRole('alert')).toContainText('That is localhost, which the page already works with.')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('header .name')).toHaveText('api')
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('written at the other address')
})

test('starts nothing once the computers change under the sheet, until the person starts over', async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      await held
      await route.continue()
    },
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  const dir = encodeURIComponent(session(api)?.cwd ?? '')
  await page.goto(`/#/again/start/${dir}`)
  await page.getByRole('textbox', { name: 'Prompt' }).fill('for the computer it showed')
  // The first address says which computer it is: the one at again.
  release()
  await expect(page.getByText('The computers changed while this sheet was open')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`#/start/${dir}$`))
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Start over' }).click()
  await expect(picked(page)).toContainText(session(api)?.cwd ?? '')
  await expect(page.getByRole('textbox', { name: 'Prompt' })).toHaveValue('for the computer it showed')
})

test('works with no computer that does not say which it is', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { instance: undefined }),
  )
  await page.goto('/')
  // A failure that is not the network's is said plainly at once, on a tint
  // of a failure's red.
  const strip = page.locator('.bar-top .strip')
  await expect(strip).toContainText('does not say which computer it is')
  const look = await strip.evaluate((e) => {
    const probe = document.body.appendChild(document.createElement('div'))
    probe.style.background = 'color-mix(in srgb, rgb(211 47 47) 8%, transparent)'
    const tint = getComputedStyle(probe).backgroundColor
    probe.remove()
    return {
      fill: getComputedStyle(e).backgroundColor,
      tint,
      color: getComputedStyle(e).color,
      text: getComputedStyle(document.body).color,
    }
  })
  expect(look.fill).toBe(look.tint)
  expect(look.color).toBe(look.text)
  await expect(page.locator('li.row:not(.skeleton)')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'New agent', exact: true })).toHaveCount(0)
  await open(page, api)
  await expect(page.locator('main .empty')).toContainText('does not say which computer it is')
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0)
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
  await tap(page, docs)
  await prompt(page, 'on its way')
  await back(page)
  await tap(page, docs)
  await page.getByRole('textbox', { name: 'Message' }).fill('the next one')
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
  release()
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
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
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    // Past the time tmag serve takes at most to answer an action.
    await page.clock.fastForward(150_000)
    await expect(page.locator('.snackbar .snack-text')).toHaveText(
      'The computer did not say how it went, so it may or may not have happened: check before trying again.',
    )
    // The prompt comes back to its box, before what was written meanwhile,
    // for the person to send again or not; the page sent it once.
    await expect(message).toHaveValue('whose answer is lost\n\nthe next one')
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(lost()).toBe(before + 1)
  } finally {
    answer.go()
  }
})

test("shows a session's screen or changes as its address says, and keeps it across a reload", async ({ page }) => {
  await paired(page)
  await page.goto(`/#/s/${api.session}/screen`)
  await expect(page.getByRole('button', { name: 'Screen' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('pre.terminal')).toContainText('ready')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Screen' })).toHaveAttribute('aria-pressed', 'true')
  // Switching takes no entry of its own: back leaves the session.
  const entries = await page.evaluate(() => history.length)
  await page.getByRole('button', { name: 'Turns' }).click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  expect(await page.evaluate(() => history.length)).toBe(entries)
  if (serves('changes')) {
    await page.getByRole('button', { name: 'Changes' }).click()
    await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/changes$`))
  }
})

test('tells of a session that begins to wait on the person while they look at another', async ({ page }) => {
  await paired(page)
  await open(page, docs)
  await expect(page.locator('header .name')).toHaveText('docs')
  person(`tmag send ${api.session} block`)
  const snack = page.locator('.snackbar')
  await expect(snack.locator('.snack-text')).toHaveText('api asks permission')
  await snack.getByRole('link', { name: 'Open' }).click()
  await expect(page.locator('header .name')).toHaveText('api')
  // What waits where the person looks is no news.
  await expect(page.locator('.snackbar')).toHaveCount(0)
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  // Nor where the list shows beside the session, which shows it there.
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, docs)
  person(`tmag send ${api.session} block`)
  await expect(row(page, api)).toHaveClass(/blocked/, { timeout: 15_000 })
  await expect(page.locator('.snackbar')).toHaveCount(0)
  await row(page, api).getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test("lays the snackbar dark on a light page, and light on a dark one and over the computer's window", async ({
  page,
}) => {
  await paired(page)
  await page.goto(`/#/s/${docs.session}/screen`)
  await expect(page.locator('pre.terminal')).toContainText('ready')
  person(`tmag send ${api.session} block`)
  const snack = page.locator('.snackbar')
  await expect(snack.locator('.snack-text')).toHaveText('api asks permission')
  const look = () =>
    snack.evaluate((e) => [
      getComputedStyle(e).backgroundColor,
      getComputedStyle(e).color,
      getComputedStyle(e.querySelector('.snack-action') as Element).color,
    ])
  const inverse = ['rgb(224, 224, 224)', 'rgb(33, 33, 33)', 'rgb(63, 81, 181)']
  await expect.poll(look).toEqual(inverse)
  await page.getByRole('button', { name: 'Turns' }).click()
  await expect.poll(look).toEqual(['rgb(50, 50, 50)', 'rgb(255, 255, 255)', 'rgb(159, 168, 218)'])
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(look).toEqual(inverse)
  await snack.getByRole('link', { name: 'Open' }).click()
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

test('shows the sessions beside the one opened on a wide screen', async ({ page }) => {
  await paired(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, api)
  await expect(page.locator('header .name')).toHaveText('api')
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeAttached()
  await expect(row(page, docs)).toBeVisible()
  await expect(row(page, api).locator('.row-link')).toHaveAttribute('aria-current', 'page')
  // Beside the list, nothing goes back to it.
  await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0)
  await row(page, docs).locator('.row-link').click()
  await expect(page.locator('header .name')).toHaveText('docs')
  await expect(row(page, docs).locator('.row-link')).toHaveAttribute('aria-current', 'page')
})

test("gives a session's title a line of its own, and says its branch on one line under it", async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  // A project named as real ones are, on a branch named as real ones are.
  const top = '/home/me/src/tmux-agent-experience'
  const repo = { top, main: top, branch: 'feat/client-craft-keeps-its-caption-on-one-line' }
  await placesAs(page, (places) => ({
    ...places,
    recent: [{ dir: session(api)?.cwd, at: '2026-11-30T02:00:00Z', repo }, ...(places.recent as unknown[])],
  }))
  await paired(page, '', 'two')
  await open(page, api)
  const name = page.locator('header .name')
  const meta = page.locator('header .meta')
  await expect(name).toHaveText('tmux-agent-experience')
  // What it does comes first, rest included, uncoloured; then its branch,
  // since when, its agent and its computer.
  await expect(meta).toHaveText(
    /^idle · feat\/client-craft-keeps-its-caption-on-one-line · (now|\d+[smhd]) · Claude Code · localhost$/,
  )
  await expect(meta.locator('.word')).toHaveCount(0)
  // Nothing shares the title's line but the bar's actions.
  const title = await name.boundingBox()
  const line = await meta.boundingBox()
  expect((title?.y ?? 0) + (title?.height ?? 0)).toBeLessThanOrEqual(line?.y ?? 0)
  await expect(page.locator('header .place')).toHaveCount(1)
  await expect(meta.locator('.place')).toHaveCount(1)
  // The line is one, cut at its end where it runs past the bar.
  const cut = await meta.evaluate((e) => ({
    height: e.getBoundingClientRect().height,
    line: Number.parseFloat(getComputedStyle(e).lineHeight),
    ellipsis: getComputedStyle(e).textOverflow,
    over: e.scrollWidth > e.clientWidth,
  }))
  expect(cut.height).toBeLessThanOrEqual(cut.line + 1)
  expect(cut.ellipsis).toBe('ellipsis')
  expect(cut.over).toBe(true)
})

test("gives a session's views a segmented control under its line, each label in the middle of a finger's target", async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  const tabs = page.locator('.tabs .tab')
  await expect(tabs.first()).toHaveText('Turns')
  await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true')
  const meta = await page.locator('header .meta').boundingBox()
  const first = await tabs.first().boundingBox()
  for (const tab of await tabs.all()) {
    const box = await tab.evaluate((e) => {
      const r = e.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(e)
      const text = range.getBoundingClientRect()
      // A finger a little above or below the segment presses it still.
      const x = r.left + r.width / 2
      const reach = [r.top - 5, r.bottom + 5].every((y) => e.contains(document.elementFromPoint(x, y)))
      return { top: r.top, above: text.top - r.top, below: r.bottom - text.bottom, reach }
    })
    expect(box.top).toBeGreaterThanOrEqual((meta?.y ?? 0) + (meta?.height ?? 0))
    expect(box.top).toBeCloseTo(first?.y ?? 0, 0)
    expect(Math.abs(box.above - box.below)).toBeLessThanOrEqual(1)
    expect(box.reach).toBe(true)
  }
})

test('keeps one pane on a phone on its side, which is too short for the sessions beside one', async ({ page }) => {
  await paired(page)
  await page.setViewportSize({ width: 844, height: 390 })
  await open(page, api)
  await expect(page.locator('header .name')).toHaveText('api')
  // The session takes the whole window, and goes back to the sessions.
  await expect(page.getByRole('heading', { name: 'Inbox' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Back' })).toBeVisible()
  expect((await page.locator('.screen.session').boundingBox())?.width).toBe(844)
  // As tall as a tablet on its side, the sessions are beside it.
  await page.setViewportSize({ width: 844, height: 600 })
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeAttached()
  await expect(page.getByRole('button', { name: 'Back' })).toHaveCount(0)
  const list = await page.locator('.pane.list').boundingBox()
  const detail = await page.locator('.pane.detail').boundingBox()
  expect(detail?.x).toBe((list?.x ?? 0) + (list?.width ?? 0))
  expect((detail?.x ?? 0) + (detail?.width ?? 0)).toBe(844)
})

test('keeps what is typed into a screen, and the focus, as the window loses the room for the sessions beside it', async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await page.setViewportSize({ width: 970, height: 630 })
  await page.goto(`/#/s/${api.session}/screen`)
  await expect(page.locator('.pane.list')).toBeAttached()
  const type = page.getByRole('textbox', { name: 'Type' })
  await type.fill('typed beside the sessions')
  await expect(type).toBeFocused()
  // The field is marked, to tell it from another drawn in its place.
  await type.evaluate((e) => Object.assign(e, { kept: true }))
  const kept = () => type.evaluate((e) => (e as HTMLInputElement & { kept?: boolean }).kept === true)
  // A tablet's keyboard takes a tall enough window under the height for two.
  await page.setViewportSize({ width: 970, height: 548 })
  await expect(page.locator('.pane.list')).toHaveCount(0)
  expect(await kept()).toBe(true)
  await expect(type).toHaveValue('typed beside the sessions')
  await expect(type).toBeFocused()
  await page.setViewportSize({ width: 970, height: 630 })
  await expect(page.locator('.pane.list')).toBeAttached()
  expect(await kept()).toBe(true)
  await expect(type).toBeFocused()
})

test('scrolls nothing sideways on a phone: code, tables and the screen fit', async ({ page }, info) => {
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
      for (const e of document.querySelectorAll<HTMLElement>('main *')) {
        const s = getComputedStyle(e)
        if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && e.scrollWidth > e.clientWidth + 1)
          wide.push(`${e.tagName.toLowerCase()}.${e.className}`)
      }
      return wide
    })
  expect(await sideways()).toEqual([])
  // A pane wider than the phone shows its columns fitted, or cut, never scrolled.
  await page.getByRole('button', { name: 'Screen' }).click()
  const tty = tmux('display-message', '-p', '-t', `main:${api.name}`, '#{pane_tty}').trim()
  appendFileSync(tty, `\r\n${'wide '.repeat(30)}${info.project.name}\r\n`)
  await expect(page.locator('pre.terminal')).toContainText(info.project.name)
  expect(await sideways()).toEqual([])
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

test('approves a plan, which the card shows as the agent wrote it', async ({ page }) => {
  test.skip(!fakes('plan'), 'the fake agent asks to approve a plan after 0.8.0')
  await paired(page)
  await open(page, api)
  await prompt(page, 'plan')
  const card = page.locator('.card')
  await expect(card.locator('.group-name')).toHaveText('Plan')
  await expect(card.getByRole('heading', { level: 2 })).toHaveText('Approve the plan?')
  await expect(card.locator('.plan h1')).toHaveText('Fix the parser')
  await expect(card.locator('.plan ol > li')).toHaveCount(3)
  // The session says what it asks, as its first request does: a plan to approve.
  await expect(page.locator('header .meta .word')).toHaveText('asks to approve a plan')
  await card.getByRole('button', { name: 'Approve' }).click()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Approved')
  await expect(card).toHaveCount(0)
  await expect.poll(() => said(api).at(-1)).toMatch(/^hook:allow/)
})

// another starts one more fake Claude Code, with its hooks and keys, or as
// fake changes its environment, for a test that ends it, in a directory of
// its own, which goes with it, or in one the test names and keeps.
async function another(name: string, session: string, fake: Record<string, string> = {}, at?: string) {
  const d = process.env.TMAG_E2E_DIR ?? ''
  // A directory of its own, which goes with it, or one the test keeps,
  // which its output stays out of.
  const dir = at ?? join(d, 'work', name)
  const out = at ? join(d, 'work', `${name}.out`) : join(dir, 'out')
  mkdirSync(dir, { recursive: true })
  writeFileSync(out, '')
  const vars = {
    TMAG_BIN: join(d, 'bin', 'tmag'),
    FAKE_SESSION: session,
    FAKE_HOOKS: '1',
    FAKE_KEYS: '1',
    FAKE_OUT: out,
    ...fake,
  }
  tmux(
    'new-window',
    '-d',
    '-n',
    name,
    '-c',
    dir,
    ...Object.entries(vars).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    join(d, 'bin', 'claude'),
  )
  const state = () =>
    JSON.parse(person('tmag list --json')).sessions.find((s: { id: string }) => s.id === session)?.state
  await expect.poll(state, { timeout: 15_000 }).toBe('idle')
  return {
    state,
    stop() {
      try {
        tmux('kill-window', '-t', `main:${name}`)
      } catch {}
      rmSync(at ? out : dir, { recursive: true, force: true })
    },
  }
}

test("puts the agent's quit command in its screen's line, which ends it once the person sends it", async ({ page }) => {
  test.skip(!serves('keys') || !fakes('quit'), 'the fake agent quits on /quit after 0.8.0')
  const session = '0f000000-0000-7000-8000-00000000000f'
  const ending = await another('ending', session)
  try {
    await paired(page)
    await page.goto(`/#/s/${session}`)
    // From the keyboard, End leaves the focus on More: the line holds the
    // command without bringing up a phone's keyboard over the screen.
    const more = page.getByRole('button', { name: 'More' })
    await more.click()
    await page.getByRole('menuitem', { name: 'End Claude Code' }).focus()
    await page.keyboard.press('Enter')
    const line = page.getByRole('textbox', { name: 'Type' })
    await expect(line).toHaveValue('/quit')
    expect(new URL(page.url()).hash).toBe(`#/s/${session}/screen`)
    await expect(more).toBeFocused()
    await expect(page.locator('pre.terminal')).toContainText('ready')
    // It waits there, read after read of the screen, until the person sends it.
    const read = (r: { url(): string }) => new URL(r.url()).searchParams.has('lines')
    await page.waitForResponse(read)
    await page.waitForResponse(read)
    expect(await ending.state()).toBe('idle')
    // The line keeps it while the turns show.
    await page.getByRole('button', { name: 'Turns' }).click()
    await expect(line).toHaveCount(0)
    await page.getByRole('button', { name: 'Screen' }).click()
    await expect(line).toHaveValue('/quit')
    await page.getByRole('button', { name: 'Enter', exact: true }).click()
    await expect.poll(ending.state, { timeout: 15_000 }).toBeUndefined()
    await expect(page.locator('.state-title')).toHaveText('This session is not running')
  } finally {
    ending.stop()
  }
})

test("shows what the agent's prompt holds beside the quit command End puts in the line, and types nothing", async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '0e000000-0000-7000-8000-00000000000e'
  // It reads lines, so that what is typed at its prompt shows, as an agent's does.
  const drafted = await another('drafted', session, { FAKE_KEYS: '' })
  try {
    await paired(page)
    // The person left something at its prompt, at the computer.
    tmux('send-keys', '-t', 'main:drafted', '-l', 'unsent terminal draft')
    await page.goto(`/#/s/${session}`)
    await page.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'End Claude Code' }).click()
    await expect(page.getByRole('textbox', { name: 'Type' })).toHaveValue('/quit')
    await expect(page.locator('pre.terminal')).toContainText('unsent terminal draft')
    const read = (r: { url(): string }) => new URL(r.url()).searchParams.has('lines')
    await page.waitForResponse(read)
    await page.waitForResponse(read)
    // Nothing reached the agent: its prompt holds the draft alone.
    expect(tmux('capture-pane', '-p', '-t', 'main:drafted')).not.toContain('/quit')
    expect(said({ ...api, name: 'drafted' })).toEqual([''])
    expect(await drafted.state()).toBe('idle')
  } finally {
    drafted.stop()
  }
})

test('keeps keys on their way from going again when their screen shows anew', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '1e000000-0000-7000-8000-00000000001e'
  const typed = await another('typed', session, { FAKE_KEYS: '' })
  try {
    await paired(page)
    // The keys reach the agent; their receipt is held on its way back.
    let release = () => {}
    const held = new Promise<void>((r) => {
      release = r
    })
    await page.route(
      (url) => url.pathname === '/v2/act',
      async (route) => {
        const response = await route.fetch()
        await held
        await route.fulfill({ response })
      },
    )
    await page.goto(`/#/s/${session}/screen`)
    const type = page.getByRole('textbox', { name: 'Type' })
    const enter = page.getByRole('button', { name: 'Enter', exact: true })
    await expect(enter).toBeEnabled()
    await type.fill('sent once')
    await enter.click()
    const sent = () => said({ ...api, name: 'typed' }).filter((l) => l === 'sent once').length
    await expect.poll(sent, { timeout: 15_000 }).toBe(1)
    // Shown anew meanwhile, the screen does not offer the line again.
    await page.getByRole('button', { name: 'Turns' }).click()
    await page.getByRole('button', { name: 'Screen' }).click()
    await expect(enter).toBeDisabled()
    // On their way, the keys keep their look, and the dots of work run
    // along the seam over them.
    const seam = page.locator('.keybar > .seam')
    await expect(seam).toBeVisible()
    const dots = await seam.boundingBox()
    const tray = await page.locator('.screen > .dock').boundingBox()
    expect(Math.abs((dots?.y ?? 0) + (dots?.height ?? 0) / 2 - (tray?.y ?? 0))).toBeLessThanOrEqual(1)
    expect(dots?.width).toBe(tray?.width)
    expect(await enter.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(63, 81, 181)')
    release()
    await expect(type).toHaveValue('')
    await expect(enter).toBeEnabled({ timeout: 15_000 })
    expect(sent()).toBe(1)
  } finally {
    typed.stop()
  }
})

test('leaves a line the person typed on the phone to them, rather than End putting the quit command over it', async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '1f000000-0000-7000-8000-00000000001f'
  const kept = await another('kept', session)
  try {
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const type = page.getByRole('textbox', { name: 'Type' })
    await type.fill('a line of my own')
    await page.getByRole('button', { name: 'Turns' }).click()
    await page.getByRole('button', { name: 'More' }).click()
    const end = page.getByRole('menuitem', { name: /End Claude Code/ })
    await expect(end).toHaveAttribute('aria-disabled', 'true')
    await expect(end).toContainText('Send or clear the line on its screen first')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Screen' }).click()
    await expect(type).toHaveValue('a line of my own')
    // Cleared, the line takes the command again.
    await type.fill('')
    await page.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'End Claude Code' }).click()
    await expect(type).toHaveValue('/quit')
    expect(await kept.state()).toBe('idle')
  } finally {
    kept.stop()
  }
})

test('waits to type while the watch does not deliver, keeping what was typed', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '1d000000-0000-7000-8000-00000000001d'
  const watched = await another('watched', session)
  try {
    const watch = await watchable(page)
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const enter = page.getByRole('button', { name: 'Enter', exact: true })
    const type = page.getByRole('textbox', { name: 'Type' })
    await expect(enter).toBeEnabled()
    await type.fill('typed before the watch went down')
    // Reads still answer; the watch does not.
    await watch.down()
    await expect(enter).toBeDisabled()
    await expect(type).toBeDisabled()
    // Waiting on the computer, they dim, Enter as every other key, with no
    // work to show.
    await expect(page.locator('.keybar > .seam')).toHaveCount(0)
    const fill = (key: Locator) => key.evaluate((e) => getComputedStyle(e).backgroundColor)
    const tab = page.getByRole('button', { name: 'Tab', exact: true })
    await expect.poll(async () => (await fill(enter)) === (await fill(tab))).toBe(true)
    expect(await fill(enter)).not.toBe('rgb(63, 81, 181)')
    await expect(page.locator('.bar-top .strip')).toHaveText('The computer does not answer. Trying again…')
    await expect(type).toHaveValue('typed before the watch went down')
    await watch.up()
    await expect(enter).toBeEnabled({ timeout: 20_000 })
    await expect(type).toHaveValue('typed before the watch went down')
    expect(await watched.state()).toBe('idle')
  } finally {
    watched.stop()
  }
})

// seamOf is the hairline over a screen's keys, as it shows.
const seamOf = (page: Page) =>
  page.locator('.screen > .dock').evaluate((e) => {
    const s = getComputedStyle(e, '::before')
    return { opacity: s.opacity, color: s.backgroundColor }
  })

test("takes a keyboard's keys on the screen once it has the focus, and leaves the page's to the page once it leaves", async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4a000000-0000-7000-8000-00000000004a'
  const focused = await another('focused', session)
  try {
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const terminal = page.locator('pre.terminal')
    await expect(terminal).toContainText('ready')
    await expect(terminal).toHaveAttribute('aria-label', 'Terminal')
    await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled()
    const before = await terminal.boundingBox()
    // A click gives it the focus, which lights the seam over the keys, and
    // moves it nowhere.
    await terminal.click()
    await expect(terminal).toBeFocused()
    await expect.poll(() => seamOf(page)).toEqual({ opacity: '1', color: 'rgb(159, 168, 218)' })
    expect(await terminal.boundingBox()).toEqual(before)
    // Keys the page hears elsewhere go to the agent.
    for (const key of ['1', '2', 'y', 'Enter']) await page.keyboard.press(key)
    const lines = () => said({ ...api, name: 'focused' })
    await expect.poll(lines).toContain('12y')
    expect(new URL(page.url()).hash).toBe(`#/s/${session}/screen`)
    // Shift+Escape leaves it, and the page's keys are the page's again.
    await page.keyboard.press('Shift+Escape')
    await expect(terminal).not.toBeFocused()
    await expect.poll(async () => (await seamOf(page)).color).not.toBe('rgb(159, 168, 218)')
    await page.keyboard.press('1')
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/s/${session}`)
    await page.keyboard.press('2')
    await expect(terminal).toContainText('ready')
    // i gives it the focus from a keyboard.
    await page.keyboard.press('i')
    await expect(terminal).toBeFocused()
    await page.keyboard.press('3')
    await page.keyboard.press('Enter')
    await expect.poll(lines).toContain('3')
    expect(new URL(page.url()).hash).toBe(`#/s/${session}/screen`)
  } finally {
    focused.stop()
  }
})

test('leaves text selected on the screen to copy, and types ^C where none is', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4b000000-0000-7000-8000-00000000004b'
  const copied = await another('copied', session)
  try {
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const terminal = page.locator('pre.terminal')
    await expect(terminal).toContainText('ready')
    await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled()
    // A drag over its rows selects them, and the selection stays.
    const box = await terminal.locator('.rows').boundingBox()
    if (!box) throw new Error('no rows')
    await page.mouse.move(box.x + 1, box.y + 4)
    await page.mouse.down()
    await page.mouse.move(box.x + 60, box.y + 6, { steps: 8 })
    await page.mouse.up()
    const selected = () => page.evaluate(() => getSelection()?.toString() ?? '')
    await expect.poll(selected).toContain('rea')
    await terminal.focus()
    expect(await selected()).toContain('rea')
    // ^C over it is the browser's, to copy it: only the key after it goes.
    const sent: string[][] = []
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/v2/act') sent.push(r.postDataJSON().keys)
    })
    await page.keyboard.press('Control+c')
    expect(await selected()).toContain('rea')
    await page.keyboard.press('7')
    await page.keyboard.press('Enter')
    await expect.poll(() => said({ ...api, name: 'copied' })).toContain('7')
    expect(sent.flat()).toEqual(['7', 'Enter'])
    // With nothing selected, ^C goes to the agent, which its terminal stops.
    await page.evaluate(() => getSelection()?.removeAllRanges())
    await page.keyboard.press('Control+c')
    await expect.poll(() => sent.flat()).toEqual(['7', 'Enter', 'C-c'])
  } finally {
    copied.stop()
  }
})

test("goes to the line over the screen's keys with /, and puts there what the agent's keys do not type, and what is pasted", async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4c000000-0000-7000-8000-00000000004c'
  const lined = await another('lined', session)
  try {
    await paired(page)
    // As a tmag that lists no keys says: it types no letter.
    await page.route('**/v2/info', (route) => infoAs(route, { keys: undefined }))
    await page.goto(`/#/s/${session}/screen`)
    const terminal = page.locator('pre.terminal')
    const type = page.getByRole('textbox', { name: 'Type' })
    await expect(terminal).toContainText('ready')
    await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled()
    await page.keyboard.press('/')
    await expect(type).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(type).not.toBeFocused()
    expect(new URL(page.url()).hash).toBe(`#/s/${session}/screen`)
    // A character the computer does not type goes to the line, which takes
    // the focus and what is typed next.
    await terminal.click()
    await page.keyboard.press('a')
    await expect(type).toBeFocused()
    await expect(type).toHaveValue('a')
    await page.keyboard.type('1')
    await expect(type).toHaveValue('a1')
    // What is pasted on the screen goes there too, for the person to send.
    await terminal.focus()
    await terminal.evaluate((e) => {
      const data = new DataTransfer()
      data.setData('text/plain', ' pasted')
      e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await expect(type).toBeFocused()
    await expect(type).toHaveValue('a1 pasted')
    await page.keyboard.press('Enter')
    await expect.poll(() => said({ ...api, name: 'lined' })).toContain('a1 pasted')
    await expect(type).toHaveValue('')
  } finally {
    lined.stop()
  }
})

test('sends the keys pressed on the screen while keys are on their way after them, in one action', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4d000000-0000-7000-8000-00000000004d'
  const burst = await another('burst', session)
  try {
    await paired(page)
    const sent: string[][] = []
    const { held, go } = hold()
    await page.route(
      (url) => url.pathname === '/v2/act',
      async (route) => {
        sent.push(route.request().postDataJSON().keys)
        const response = await route.fetch()
        if (sent.length === 1) await held
        await route.fulfill({ response })
      },
    )
    await page.goto(`/#/s/${session}/screen`)
    const terminal = page.locator('pre.terminal')
    await expect(terminal).toContainText('ready')
    await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled()
    await terminal.click()
    // The first goes at once; its receipt is held while more are pressed.
    await page.keyboard.press('1')
    await expect.poll(() => sent.length).toBe(1)
    for (const key of ['2', '3', '4']) await page.keyboard.press(key)
    await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeDisabled()
    go()
    await expect.poll(() => sent).toEqual([['1'], ['2', '3', '4']])
    await page.keyboard.press('Enter')
    await expect.poll(() => said({ ...api, name: 'burst' })).toContain('1234')
    expect(sent).toEqual([['1'], ['2', '3', '4'], ['Enter']])
  } finally {
    burst.stop()
  }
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
  const card = page.locator('.card')
  await expect(card).toContainText('tmag can no longer answer this from here.')
  await expect(card.getByRole('button', { name: 'Allow' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Open its screen' }).click()
  await expect(page.getByRole('button', { name: 'Screen', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('pre.terminal')).toBeVisible()
  // The agent's own dialog still waits; answer it so that the session goes on.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.goto(`/#/s/${api.session}`)
  await page.reload()
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
})

// silence is what the page says of a computer that does not answer, in
// any words it has for it.
const silence = /does not answer|has not answered/

test('says once, in the bar, that a computer stopped answering, and shows its sessions as they were', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(page.locator('.card')).toBeVisible()
  await back(page)
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    // The bar says it, under its title row and over the inbox, in a quiet
    // line at a caption's size, as the line under a title is.
    const strip = page.locator('.bar-top .strip')
    await expect(strip).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    const look = await strip.evaluate((e) => {
      const s = getComputedStyle(e)
      const text = e.querySelector('.notice-text')?.getBoundingClientRect().height ?? 0
      return { font: s.fontSize, line: Number.parseFloat(s.lineHeight), text, color: s.color }
    })
    expect(look.font).toBe('13px')
    expect(look.text).toBeLessThanOrEqual(look.line + 1)
    const title = await page.locator('.bar-top .head-row').boundingBox()
    const box = await strip.boundingBox()
    const views = await page.locator('main .section').first().boundingBox()
    expect(box?.y ?? 0).toBeGreaterThanOrEqual((title?.y ?? 0) + (title?.height ?? 0))
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(views?.y ?? 0)
    // The rows say as of when, dimmed, and nothing else says it.
    await expect(row(page, api)).toHaveClass(/stale/)
    await expect(row(page, api).locator('.when')).toHaveText(/^as of \d\d:\d\d$/)
    await expect(page.getByText(silence)).toHaveCount(1)
    await expect(page.locator('main .notice')).toHaveCount(0)
    // In its session, the line under its title says as of when, and its
    // card, its turns read before and its message box say nothing of it.
    await tap(page, api)
    await expect(page.locator('header .meta')).toHaveText(/^asks permission · as of \d\d:\d\d · Claude Code$/)
    await expect(page.locator('.turn').first()).toBeVisible()
    await expect(page.locator('.card').getByRole('button', { name: 'Allow' })).toBeDisabled()
    await expect(strip).toHaveText('The computer does not answer. Trying again…')
    expect(await page.locator('header .meta').evaluate((e) => getComputedStyle(e).color)).toBe(look.color)
    await expect(page.getByText(silence)).toHaveCount(1)
  } finally {
    startServe()
  }
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.locator('header .meta')).toHaveText(/^asks permission · (now|\d+m) · Claude Code$/)
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await back(page)
  await expect(row(page, api)).not.toHaveClass(/stale/)
})

test('says plainly that a computer has not answered once it has not for 30 s, on whichever screen shows it', async ({
  page,
}) => {
  await page.clock.install()
  await paired(page)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    const strip = page.locator('.bar-top .strip')
    await expect(strip).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    await page.clock.fastForward(31_000)
    const plain = /^localhost has not answered since \d\d:\d\d\. Trying again…$/
    await expect(strip).toHaveText(plain)
    await expect(strip).toHaveClass(/danger/)
    // The session's bar says it as plainly as the inbox's did.
    await tap(page, api)
    await expect(page.locator('header .name')).toHaveText('api')
    await expect(strip).toHaveText(plain, { timeout: 2_000 })
  } finally {
    startServe()
  }
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
})

test('says the turns of a session show once its computer answers, which it has not since the page opened', async ({
  page,
}) => {
  await paired(page)
  const refused = (url: URL) => url.pathname.startsWith('/v2/')
  await page.route(refused, (route) => route.abort('failed'))
  await open(page, api)
  await expect(page.locator('.bar-top .strip')).toHaveText('The computer does not answer. Trying again…', {
    timeout: 20_000,
  })
  // Nothing is read while the session is not known: the timeline says when
  // its turns show, quietly, and nothing runs.
  const waits = page.locator('.timeline .state', { hasText: 'Its turns show' })
  await expect(waits).toHaveText('Its turns show once localhost answers.')
  await expect(waits).not.toHaveClass(/state-loading/)
  await expect(page.locator('main .dots')).toHaveCount(0)
  await expect(page.getByText('Reading its turns…')).toHaveCount(0)
  await page.unroute(refused)
  // Once it answers and shows the session, its turns are read.
  await expect(page.locator('header .name')).toHaveText('api', { timeout: 20_000 })
  await expect(page.locator('.turn').first().or(page.getByText('No turns yet.'))).toBeVisible()
  await expect(waits).toHaveCount(0)
  await expect(page.locator('.strip')).toHaveCount(0)
})

test("says on the computers' screen in the computer's own row that it does not answer, and in no strip", async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    const strip = page.locator('.bar-top .strip')
    await expect(strip).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    const it = (await computers(page)).first()
    await expect(it.locator('.computer-state')).toHaveText('The computer does not answer. Trying again…')
    await expect(strip).toHaveCount(0)
    await expect(page.getByText(silence)).toHaveCount(1)
    // Beside the sessions, the list's bar still speaks for the list.
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('.pane.list .bar-top .strip')).toHaveText('The computer does not answer. Trying again…')
    await expect(page.locator('.pane.detail .strip')).toHaveCount(0)
  } finally {
    startServe()
  }
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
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
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Copied')
  await expect.poll(clipboard).toBe('Run this:\n\n```sh\ngo test ./internal/...\n```\n\nThen push.')
  await page.locator('.reply').last().locator('figure.code-block [data-copy]').click()
  await expect.poll(clipboard).toBe('go test ./internal/...\n')
})

// refuseWhole answers a read of a turn whole as a tmag of 0.8.0 or before
// does, which reads none so, and returns the reads it refused.
async function refuseWhole(page: Page): Promise<string[]> {
  const refused: string[] = []
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('turn'),
    (route) => {
      refused.push(route.request().url())
      return route.fulfill({
        status: 400,
        json: {
          schema: 'tmag/v2',
          error: { code: 'usage', message: 'read needs last=1, lines=1..2000 or turns=1..20' },
        },
      })
    },
  )
  return refused
}

test('copies a cut reply whole, and shows all of it, only while its turn is the last, where tmag reads no turn whole', async ({
  page,
}) => {
  await copies(page)
  await paired(page)
  const refused = await refuseWhole(page)
  await open(page, api)
  const copy = () => page.getByRole('button', { name: 'Copy the reply' }).last().click()
  const last = async () => (await copied(page)).at(-1)
  const turns = (url: URL) => url.pathname === '/v2/read' && url.searchParams.get('turns') === '20'
  // A tmag that says it cut a reply is taken at its word.
  await page.route(turns, async (route) => {
    const res = await route.fetch()
    const doc = await res.json()
    for (const t of doc.turns)
      if (t.reply === 'answered: say it whole') Object.assign(t, { reply: 'answered: say…', cut: true })
    await route.fulfill({ response: res, json: doc })
  })
  await prompt(page, 'say it whole')
  await expect(page.locator('.reply').last()).toHaveText('answered: say…')
  await idle(api)
  await copy()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Copied')
  await expect.poll(last).toBe('answered: say it whole')
  // Asked once, tmag is asked no more for a turn whole.
  expect(refused).toHaveLength(1)
  const turn = page.locator('.turn').last()
  await turn.getByRole('button', { name: 'Show all of the reply' }).click()
  await expect(turn.locator('.reply')).toHaveText('answered: say it whole')
  await expect(turn.getByRole('button', { name: 'Show all of the reply' })).toHaveCount(0)
  await page.unroute(turns)
  // A reply in three-byte characters, which tmag cuts a byte short of 16 KiB.
  const han = `zh${'中'.repeat(6000)}`
  await prompt(page, han)
  await expect(page.locator('.reply').last()).toContainText('answered: zh中中中', { timeout: 15_000 })
  await idle(api)
  await copy()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Copied')
  await expect.poll(last).toBe(`answered: ${han}`)
  // The turn shown is no longer the last once another ended: what shows of
  // it is copied, and said to be cut.
  await prompt(page, `ORIGINAL ${'x'.repeat(17_000)}`)
  await expect(page.locator('.reply').last()).toContainText('answered: ORIGINAL', { timeout: 15_000 })
  await page.route(turns, () => {})
  tmux('send-keys', '-t', paneOf(api).id, 'NEWER', 'Enter')
  await expect.poll(() => said(api).at(-1)).toBe('NEWER')
  await idle(api)
  await copy()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Copied its first 16 KiB: tmag cut the rest.')
  await expect.poll(last).toBe(`answered: ORIGINAL ${'x'.repeat(16_381 - 19)}…`)
  expect(refused).toHaveLength(1)
  // Read anew, it is not the last turn: asked for all of it, tmag refuses,
  // the page says what it reads of it, and offers no more of it.
  await page.unroute(turns)
  await page.reload()
  const original = page.locator('.turn', { has: page.locator('.prompt', { hasText: 'ORIGINAL' }) }).last()
  await original.getByRole('button', { name: 'Show all of the reply' }).click()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('tmag on this computer reads only its first 16 KiB.')
  await expect(original.getByRole('button', { name: 'Show all of the reply' })).toHaveCount(0)
  await expect(original.getByRole('button', { name: 'Copy the reply' })).toBeVisible()
  expect(refused).toHaveLength(2)
})

// long is a reply of more than 16 KiB, a line at a time, whose last line
// says it is the end.
const long = (name: string) =>
  `${Array.from({ length: 1200 }, (_, i) => `${name}, line ${i}`).join('\n')}\n\nThe end of ${name}.`

test('shows all of a reply tmag cut, where it stays, and copies any reply tmag cut whole', async ({ page }, info) => {
  test.skip(!serves('jump'), 'tmag reads a turn whole after 0.8.0, as it shows one in tmux')
  await copies(page)
  await paired(page)
  const first = long(`first on ${info.project.name}`)
  const second = long(`second on ${info.project.name}`)
  addTurn(api, { id: `p-first-${info.project.name}`, prompt: `Write it all on ${info.project.name}`, reply: first })
  addTurn(api, { id: `p-second-${info.project.name}`, prompt: `And more on ${info.project.name}`, reply: second })
  const wholes: string[] = []
  page.on('request', (r) => new URL(r.url()).searchParams.has('turn') && wholes.push(r.url()))
  await open(page, api)
  const turn = (text: string) => page.locator('.turn', { has: page.locator('.prompt', { hasText: text }) })
  const one = turn(`Write it all on ${info.project.name}`)
  const two = turn(`And more on ${info.project.name}`)
  const all = (t: Locator) => t.getByRole('button', { name: 'Show all of the reply' })
  const last = async () => (await copied(page)).at(-1)
  await expect(two.locator('.reply')).toContainText(`second on ${info.project.name}, line 0`)
  await expect(two.locator('.reply')).not.toContainText('The end of second')
  // All of the last reply unfolds under where the person reads, at the end
  // of the turns: the last line tmag left whole stays where it showed.
  await page.locator('main.scroll').evaluate((e) => {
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
  // A turn that is not the last is copied whole too.
  await expect(one.locator('.reply')).not.toContainText('The end of first')
  await one.getByRole('button', { name: 'Copy the reply' }).click()
  await expect(page.locator('.snackbar .snack-text')).toHaveText('Copied')
  await expect.poll(last).toBe(first)
  await all(one).click()
  await expect(one.locator('.reply')).toContainText(`The end of first on ${info.project.name}.`)
  // What shows whole is copied as it shows, read no more.
  const read = wholes.length
  await one.getByRole('button', { name: 'Copy the reply' }).click()
  await expect.poll(() => copied(page)).toHaveLength(2)
  expect(await last()).toBe(first)
  expect(wholes).toHaveLength(read)
})

// shownAt is how far down the window a line of text in an element shows.
const shownAt = (in_: Locator, text: string) =>
  in_.evaluate((e, text) => {
    const lines = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    for (let n = lines.nextNode(); n; n = lines.nextNode()) {
      const at = n.textContent?.indexOf(text) ?? -1
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(n, at)
      range.setEnd(n, at + text.length)
      return range.getClientRects()[0]?.top ?? Number.NaN
    }
    return Number.NaN
  }, text)
