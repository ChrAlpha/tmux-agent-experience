import { appendFileSync } from 'node:fs'
import { type Browser, expect, type Locator, type Page } from '@playwright/test'
import {
  another,
  api,
  desktop,
  docs,
  hold,
  idle,
  infoAs,
  open,
  paired,
  picked,
  quiet,
  seen,
  silence,
  silent,
  stalled,
  startIn,
  test,
  tint,
  watchable,
} from './helpers'
import { fakes, paneOf, person, said, serves, session, titles, tmux } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

/** A pane's screen, as the page names it to assistive technology. */
const inkOf = (page: Page) => page.getByRole('document', { name: /^Screen of / })

/** The line over a screen's keys. */
const lineOf = (page: Page) => page.getByRole('textbox', { name: 'Type' })

/** A key under a screen, by its name. */
const keyOf = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** What a pane's page says of it beside its name. */
const metaOf = (page: Page) => page.locator('.p-sub, .sh-meta')

/** A pane's page, at the address tmag names the pane by. */
const paneAt = (p: { server: string; id: string }) => `/#/p/${encodeURIComponent(`${p.server}:${p.id}`)}`

/** The terminal of a window an agent of a test runs in. */
const ttyOf = (window: string) => tmux('display-message', '-p', '-t', `main:${window}`, '#{pane_tty}').trim()

/** The keys of each action the page sends, as it sends them. */
function acts(page: Page): string[][] {
  const sent: string[][] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/v2/act') sent.push(r.postDataJSON().keys)
  })
  return sent
}

/** What a key's cap played: the keyframes it ran, and the properties its transitions moved. */
interface Played {
  keyframes: string[]
  transitions: string[]
}

// playing watches a key's cap, from before it is pressed, and gives the
// way to read what it played since.
async function playing(cap: Locator): Promise<() => Promise<Played>> {
  await cap.evaluate((e: HTMLElement & { played?: Played }) => {
    const played: Played = { keyframes: [], transitions: [] }
    e.played = played
    e.addEventListener('animationstart', (a) => played.keyframes.push(a.animationName))
    e.addEventListener('transitionrun', (t) => played.transitions.push(t.propertyName))
  })
  return () => cap.evaluate((e: HTMLElement & { played?: Played }) => e.played as Played)
}

// onDesk runs what a test does on a desk's page, 1280 by 800 with a mouse,
// which ends it as the guard ends the phone's: no route left in flight.
async function onDesk(browser: Browser, run: (page: Page) => Promise<void>) {
  const { context, page } = await desktop(browser)
  try {
    await run(page)
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await context.close()
  }
}

// shows says whether a screen's first or last line is in view: in the
// device's rows on a desk, between the page's bar and the keys on a phone.
const shows = (page: Page, which: 'first' | 'last') =>
  page.evaluate((which) => {
    const screen = document.querySelector('.ink-screen') as Element
    const range = document.createRange()
    range.selectNodeContents(screen)
    const lines = [...range.getClientRects()].filter((r) => r.width > 0)
    const at = (which === 'first' ? lines[0] : lines.at(-1)) as DOMRect
    const desk = screen.closest('.ink-device') ? screen.getBoundingClientRect() : null
    const top = desk?.top ?? (document.querySelector('.p-head') as Element).getBoundingClientRect().bottom
    const bottom = desk?.bottom ?? (document.querySelector('.p-inkbar') as Element).getBoundingClientRect().top
    return at.top >= top - 0.5 && at.bottom <= bottom + 0.5
  }, which)

test('keeps the screen current while it shows', async ({ page }, info) => {
  await paired(page)
  await page.goto(`/#/s/${docs.session}/screen`)
  await expect(inkOf(page)).toContainText('ready')
  // The agent writes to its terminal, which no event reports.
  appendFileSync(ttyOf(docs.name), `\r\nstill thinking on ${info.project.name}\r\n`)
  await expect(inkOf(page)).toContainText(`still thinking on ${info.project.name}`)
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
  await expect(inkOf(page)).toContainText('ready')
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

test('shows a short screen at the top of its room, and follows the end of a long one, over the keys, on a phone and on a desk', async ({
  page,
  browser,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '1b000000-0000-7000-8000-00000000001b'
  const short = await another('short', session)
  try {
    // A pane far taller than the room a phone, or a desk, has for it.
    tmux('resize-window', '-t', 'main:short', '-x', '60', '-y', '80')
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    await expect(inkOf(page)).toContainText('ready')
    await expect(keyOf(page, 'Enter')).toBeVisible()
    // Its screen holds a few rows.
    await expect.poll(() => shows(page, 'first')).toBe(true)
    await onDesk(browser, async (desk) => {
      await desk.goto(`/#/s/${session}/screen`)
      await expect(inkOf(desk)).toContainText('ready')
      await expect.poll(() => shows(desk, 'first')).toBe(true)
      appendFileSync(
        ttyOf('short'),
        `\r\n${Array.from({ length: 80 }, (_, i) => `row ${i}`).join('\r\n')}\r\nthe last row\r\n`,
      )
      for (const p of [page, desk]) {
        await expect(inkOf(p)).toContainText('the last row')
        await expect.poll(() => shows(p, 'last')).toBe(true)
      }
      // Taking a keyboard's keys, from one or a click, it stays at its end.
      await desk.keyboard.press('i')
      await expect(inkOf(desk)).toBeFocused()
      expect(await shows(desk, 'last')).toBe(true)
      await desk.keyboard.press('Control+]')
      await expect(inkOf(desk)).not.toBeFocused()
      await inkOf(desk).click()
      await expect(inkOf(desk)).toBeFocused()
      expect(await shows(desk, 'last')).toBe(true)
    })
  } finally {
    short.stop()
  }
})

// The pan is a change of the redesign: a pane too wide for a phone at a
// size it reads no longer shrinks past it, it scrolls sideways.
test("fits a pane's columns to a phone's width at a size it reads, and pans a wider one from its bottom left, which two taps show whole", async ({
  page,
}) => {
  test.skip(!titles(), 'tmag says how wide a pane is after 0.8.0')
  const session = '1a000000-0000-7000-8000-00000000001a'
  const fitted = await another('fitted', session)
  try {
    // Columns a phone fits at a size between the smallest it reads and the largest.
    tmux('resize-window', '-t', 'main:fitted', '-x', '60', '-y', '20')
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const ink = inkOf(page)
    await expect(ink).toContainText('ready')
    const room = page.locator('.p-ink')
    const told = page.locator('.p-ink-mode')
    await expect(room).toHaveAttribute('data-mode', 'fit')
    await expect(told).toHaveCount(0)
    // How far the pane's columns run past the room inside the page's margins.
    const past = () =>
      room.evaluate((e) => {
        const s = getComputedStyle(e)
        const box = e.getBoundingClientRect()
        const rows = (e.querySelector('.ink-screen') as Element).getBoundingClientRect()
        return Math.max(
          rows.right - (box.right - Number.parseFloat(s.paddingRight)),
          box.left + Number.parseFloat(s.paddingLeft) - rows.left,
        )
      })
    await expect.poll(past).toBeLessThanOrEqual(0.5)
    const size = () => ink.evaluate((e) => Number.parseFloat(getComputedStyle(e).fontSize))
    expect(await size()).toBeGreaterThanOrEqual(9)
    expect(await size()).toBeLessThanOrEqual(13)
    // Twice as wide, it would be smaller than a phone reads: it shows at
    // 11 px, from the left of its last rows, and pans.
    tmux('resize-window', '-t', 'main:fitted', '-x', '120', '-y', '30')
    await expect(room).toHaveAttribute('data-mode', 'pan')
    await expect(told).toHaveText('120 cols · 11px · double-tap for overview')
    expect(await size()).toBe(11)
    const where = () =>
      room.evaluate((e) => ({
        left: e.scrollLeft,
        end: e.scrollHeight - e.scrollTop - e.clientHeight < 2,
        sideways: e.scrollWidth > e.clientWidth,
      }))
    expect(await where()).toEqual({ left: 0, end: true, sideways: true })
    // Two taps show it whole, and two more read it again.
    await room.dblclick()
    await expect(room).toHaveAttribute('data-mode', 'fit')
    await expect(told).toHaveText('overview · double-tap to read')
    expect(await size()).toBeLessThan(9)
    await expect.poll(past).toBeLessThanOrEqual(0.5)
    await room.dblclick()
    await expect(room).toHaveAttribute('data-mode', 'pan')
    expect(await size()).toBe(11)
  } finally {
    fitted.stop()
  }
})

test("fits a pane to a desk's stage between the smallest type a desk reads and the largest it needs, and keeps it and its keys in the stage however narrow", async ({
  browser,
}) => {
  test.skip(!titles() || !serves('keys'), 'tmag says how wide a pane is after 0.8.0')
  const session = '6a000000-0000-7000-8000-00000000006a'
  const sized = await another('sized', session)
  try {
    tmux('resize-window', '-t', 'main:sized', '-x', '100', '-y', '30')
    await onDesk(browser, async (page) => {
      await page.goto(paneAt(paneOf({ ...api, name: 'sized', session })))
      const ink = inkOf(page)
      await expect(ink).toContainText('ready')
      // Its head says where the pane is and how large.
      const geometry = page.locator('.ink-geo')
      await expect(geometry).toHaveText(/^localhost %\d+ · 100×30$/)
      const sizing = () =>
        ink.evaluate((e) => ({
          size: Number.parseFloat(getComputedStyle(e).fontSize),
          sideways: e.scrollWidth > e.clientWidth,
        }))
      const { size, sideways } = await sizing()
      expect(size).toBeGreaterThanOrEqual(10)
      expect(size).toBeLessThanOrEqual(13)
      expect(sideways).toBe(false)
      // The keys a desk answers with, in one row, and the key that gives the screen the keyboard.
      const names = await page.locator('.keybar .key[aria-label]').evaluateAll((all) => all.map((k) => k.ariaLabel))
      expect(names).toEqual([
        'Escape',
        'Tab',
        'Shift-Tab',
        'Left',
        'Up',
        'Down',
        'Right',
        'Backspace',
        'Space',
        'Enter',
        'Control-C',
      ])
      // Whether the device stays in the stage, and every key in the device.
      const kept = () =>
        page.evaluate(() => {
          const device = (document.querySelector('.ink-device') as Element).getBoundingClientRect()
          const stage = (document.querySelector('.d-stage-body') as Element).getBoundingClientRect()
          const keys = [...document.querySelectorAll('.ink-device .key')].map((k) => k.getBoundingClientRect())
          return (
            device.left >= stage.left - 0.5 &&
            device.right <= stage.right + 0.5 &&
            keys.every((k) => k.left >= device.left - 0.5 && k.right <= device.right + 0.5)
          )
        })
      expect(await kept()).toBe(true)
      await expect(page.getByRole('button', { name: 'Capture' })).toBeVisible()
      // Beside the list on a small laptop, every key stays, Capture by its key alone.
      await page.setViewportSize({ width: 960, height: 720 })
      await expect.poll(kept).toBe(true)
      await expect(page.getByRole('button', { name: 'Capture' })).toBeVisible()
      // Too large for the stage at the smallest type, it scrolls inside it.
      await page.setViewportSize({ width: 1280, height: 800 })
      tmux('resize-window', '-t', 'main:sized', '-x', '200', '-y', '50')
      await expect(geometry).toHaveText(/ · 200×50$/)
      await expect.poll(sizing).toEqual({ size: 10, sideways: true })
      expect(await kept()).toBe(true)
    })
  } finally {
    sized.stop()
  }
})

// A screen is ink in either theme: its colours are the terminal's, not
// the page's.
test("shows a screen's colours, underlines and strikethrough as its escapes name them, in ink in either theme", async ({
  page,
}) => {
  test.skip(!serves('keys'), "tmag reads a screen's colours after 0.7.0")
  const session = '1c000000-0000-7000-8000-00000000001c'
  const styled = await another('styled', session)
  try {
    await paired(page)
    await page.goto(`/#/s/${session}/screen`)
    const terminal = inkOf(page)
    await expect(terminal).toContainText('ready')
    // The agent styles words as modern TUIs do, with subparameters joined
    // by colons (a curly underline, an underline's colour, a true colour
    // in a colour space), which tmux keeps or rewrites as it reads the
    // screen.
    appendFileSync(
      ttyOf('styled'),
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
    const inks: string[] = []
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      const fg = await terminal.evaluate((e) => getComputedStyle(e).color)
      expect(fg).toBe(await tint(page, '--ink-text'))
      inks.push(fg, await page.locator('.p-ink').evaluate((e) => getComputedStyle(e).backgroundColor))
      const plain = { color: fg, line: 'none', style: 'normal', weight: '400', opacity: '1' }
      expect(await look('true')).toEqual({ ...plain, color: 'rgb(255, 128, 0)' })
      expect(await look('curly')).toEqual({ ...plain, line: 'underline' })
      expect(await look('coloured')).toEqual({ ...plain, line: 'underline', weight: '700' })
      expect(await look('struck')).toEqual({ ...plain, line: 'line-through' })
      expect(await look('both')).toEqual({ ...plain, line: 'underline line-through' })
      await expect(terminal.locator('span', { hasText: 'plain' })).toHaveCount(0)
    }
    // The light page's screen is the dark one's.
    expect(inks.slice(0, 2)).toEqual(inks.slice(2))
  } finally {
    styled.stop()
  }
})

test('lays the keys a thumb answers with in two rows of eight on one grid, each key over the one under it, with no gap a finger misses', async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await page.goto(`/#/s/${api.session}/screen`)
  await expect(keyOf(page, 'Enter')).toBeVisible()
  const keys = await page.locator('.pkeys .key').evaluateAll((all) =>
    all.map((k) => {
      const r = k.getBoundingClientRect()
      return { name: k.ariaLabel, left: r.left, right: r.right, top: r.top, height: r.height }
    }),
  )
  const [first, second] = [keys.slice(0, 8), keys.slice(8)]
  expect(first.map((k) => k.name)).toEqual(['Escape', 'Tab', 'Shift-Tab', 'Left', 'Up', 'Down', 'Right', 'Control-C'])
  expect(second.map((k) => k.name)).toEqual(['Type a line', 'y', 'n', '1', '2', '3', 'Space', 'Enter'])
  const width = page.viewportSize()?.width ?? 0
  for (const row of [first, second]) {
    for (const k of row) {
      expect(k.top).toBe(row[0]?.top)
      expect(k.height).toBeGreaterThanOrEqual(44)
    }
    // The row stands as far from either edge of the page.
    expect(Math.abs((row[0]?.left ?? 0) - (width - (row.at(-1)?.right ?? 0)))).toBeLessThan(0.5)
  }
  for (const [i, k] of first.entries()) {
    expect(Math.abs(k.left - (second[i]?.left ?? Number.NaN))).toBeLessThan(0.5)
    expect(Math.abs(k.right - (second[i]?.right ?? Number.NaN))).toBeLessThan(0.5)
  }
  // A press anywhere between two keys, side by side or one over the other,
  // presses one of them.
  const lost = await page.locator('.pkeys').evaluate((grid) => {
    const all = [...grid.querySelectorAll('.key')]
    const at = (x: number, y: number) => all.find((k) => k.contains(document.elementFromPoint(x, y)))
    const caps = all.map((k) => k.getBoundingClientRect())
    const missed: string[] = []
    for (const [i, a] of caps.entries()) {
      const right = caps[i + 1]
      if (right && i !== 7 && !at((a.right + right.left) / 2, a.top + a.height / 2))
        missed.push(`between ${i} and ${i + 1}`)
      const under = caps[i + 8]
      if (under && !at(a.left + a.width / 2, (a.bottom + under.top) / 2)) missed.push(`under ${i}`)
    }
    return missed
  })
  expect(lost).toEqual([])
  // Aa goes to the line, a phone's keyboard with it.
  await keyOf(page, 'Type a line').click()
  await expect(lineOf(page)).toBeFocused()
})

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
  await expect(metaOf(page)).toContainText('started')
  await expect(metaOf(page).locator('.tag')).toHaveAttribute('title', 'Pi')
  await expect(inkOf(page)).toBeVisible()
  await expect(keyOf(page, 'Escape')).toBeVisible()
  // Its pane shows a session, as the agent's would once its dialog is answered.
  await expect(page.getByRole('status').filter({ hasText: 'Pi started.' })).toHaveText(
    'Pi started. Your prompt waits in its message box.',
  )
  await page.getByRole('link', { name: 'Open its session' }).click()
  await expect.poll(() => new URL(page.url()).hash).toBe(`#/s/${docs.session}`)
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('held for its session')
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
  await expect(inkOf(page)).toContainText('ready')
  gone = true
  // Its session ended with it, as an agent's does: nothing failed.
  await expect(page.getByText('Its window closed', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(inkOf(page)).toHaveCount(0)
  await expect(keyOf(page, 'Escape')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Open its session' })).toHaveAttribute('href', `#/s/${api.session}`)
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
  await expect(page.getByText('tmag on this computer does not read a pane.')).toBeVisible()
  await expect(keyOf(page, 'Escape')).toHaveCount(0)
  expect(reads).toEqual([])
})

test('opens the pane of an agent that shows no session yet at its address, on a phone and a desk, and offers another agent there once its window closed', async ({
  page,
  browser,
}) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  const quiet = await silent('jot')
  try {
    await paired(page)
    await page.goto(paneAt(quiet.pane))
    // It is named by its project, its agent beside it.
    await expect(page.getByRole('heading', { name: 'jot' })).toBeVisible()
    await expect(metaOf(page)).toContainText('no session yet')
    await expect(metaOf(page).locator('.tag')).toHaveAttribute('title', 'Claude Code')
    await expect(inkOf(page)).toContainText('ready')
    await expect(keyOf(page, 'Escape')).toBeVisible()
    await expect(lineOf(page)).toHaveAttribute('placeholder', `Type a line into localhost ${quiet.pane.id}`)
    await expect(page.getByText(/Your prompt is kept|started\./)).toHaveCount(0)
    await onDesk(browser, async (desk) => {
      await desk.goto(paneAt(quiet.pane))
      await expect(desk.getByRole('heading', { name: 'jot' })).toBeVisible()
      await expect(metaOf(desk)).toContainText('no session yet')
      await expect(inkOf(desk)).toContainText('ready')
      await expect(desk.locator('.ink-head')).toContainText(`localhost ${quiet.pane.id} · `)
      await expect(desk.getByRole('button', { name: 'Capture' })).toBeVisible()
    })
    // It quits before its first hook, as an agent does when its dialog is
    // declined: nothing is read or typed there any more.
    quiet.stop()
    await expect(page.getByText('Not started', { exact: true })).toBeVisible()
    await expect(page.getByText('Its window closed before it showed a session.')).toBeVisible()
    await expect(metaOf(page)).toContainText('no session')
    await expect(metaOf(page)).not.toContainText('no session yet')
    await expect(inkOf(page)).toHaveCount(0)
    await expect(keyOf(page, 'Escape')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'New agent here' })).toHaveAttribute(
      'href',
      `#/start/${encodeURIComponent(quiet.dir)}`,
    )
  } finally {
    quiet.stop()
  }
})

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
    await expect(metaOf(page)).toContainText('no session yet')
    await expect(metaOf(page).locator('.tag')).toHaveAttribute('title', 'Claude Code')
    const kept = page.getByRole('status').filter({ hasText: 'Your prompt is kept' })
    await expect(kept).toHaveText(
      'Your prompt is kept: it goes into the message box once Claude Code shows its session.',
    )
    await expect(inkOf(page)).toContainText('ready')
    await expect(keyOf(page, 'Escape')).toBeVisible()
    // It quits before its first hook, as an agent does when its dialog is
    // declined: nothing is typed there any more, and the prompt it held goes
    // along to another agent started there.
    quiet.stop()
    await expect(page.getByText('Not started', { exact: true })).toBeVisible()
    await expect(
      page.getByText('Its window closed before it showed a session, so it did not get your prompt.'),
    ).toBeVisible()
    await expect(metaOf(page)).toContainText('no session')
    await expect(kept).toHaveCount(0)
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
    // The list links to its pane's screen.
    const link = page.locator(`a[href$="p/${encodeURIComponent(`${notes.pane.server}:${notes.pane.id}`)}"]`)
    await expect(link).toHaveCount(1)
    await link.click()
    await expect.poll(() => new URL(page.url()).hash).toBe(paneAt(notes.pane).slice(1))
    await expect(page.getByRole('heading', { name: 'notes' })).toBeVisible()
    await expect(metaOf(page)).toContainText('no session yet')
    await expect(inkOf(page)).toContainText('ready')
    // Where no session runs and that pane's agent does, no agent is said
    // not to run.
    const listed = JSON.parse(person('tmag list --json')).panes.find((p: { cwd?: string }) => p.cwd === notes.dir)
    await quiet(page, [listed])
    await page.goto('/')
    await page.reload()
    await expect(link).toHaveCount(1)
    await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  } finally {
    notes.stop()
  }
})

test('types into what a session shows, on the screen the person reads', async ({ page }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await open(page, api)
  await page.getByRole('tab', { name: 'Screen' }).click()
  await expect(inkOf(page)).toContainText('ready')
  // The line goes before whichever key is pressed; what the person writes
  // while it is typed waits for the next key, which waits for the screen
  // to be read again.
  await lineOf(page).fill('typed on')
  await keyOf(page, 'Space').click()
  await lineOf(page).fill('the screen')
  await keyOf(page, 'Enter').click()
  await expect.poll(() => said(api)).toContain('typed on the screen')
  await expect(lineOf(page)).toHaveValue('')
})

test("presses a key's cap as any control gives way under a press, and leaves the cap of a key a keyboard types on a desk's screen still", async ({
  page,
  browser,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await open(page, api)
  await page.getByRole('tab', { name: 'Screen' }).click()
  await expect(inkOf(page)).toContainText('ready')
  // A tap types its key, and plays no keyframes on its cap: the press is
  // the control's own.
  const sent = acts(page)
  const esc = keyOf(page, 'Escape')
  const tapped = await playing(esc)
  await esc.tap()
  await expect.poll(() => sent.flat()).toEqual(['Escape'])
  expect((await tapped()).keyframes).toEqual([])
  await onDesk(browser, async (desk) => {
    await open(desk, api)
    await desk.getByRole('tab', { name: 'Screen' }).click()
    await expect(inkOf(desk)).toContainText('ready')
    const cap = keyOf(desk, 'Escape')
    await expect(cap).toBeEnabled()
    const sent = acts(desk)
    // Under the pointer, its cap gives way at once, and its key goes as it
    // is let go.
    const at = await cap.boundingBox()
    if (!at) throw new Error('no cap for Escape')
    await desk.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await desk.mouse.down()
    expect(
      await cap.evaluate((e) => {
        const s = getComputedStyle(e)
        return { translate: s.translate, duration: s.transitionDuration.split(',')[0] }
      }),
    ).toEqual({ translate: '0px 1px', duration: '0s' })
    await desk.mouse.up()
    await expect.poll(() => sent.flat()).toEqual(['Escape'])
    // A key the keyboard types goes as that key, and its cap does not move,
    // once the pointer that left it let it go.
    await inkOf(desk).click()
    await expect(cap).toBeEnabled()
    const still = (e: Element) =>
      new Promise<number>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(e.getAnimations().length))))
    await expect.poll(() => cap.evaluate(still)).toBe(0)
    const typed = await playing(cap)
    await desk.keyboard.press('Escape')
    await expect.poll(() => sent.flat()).toEqual(['Escape', 'Escape'])
    expect(await typed()).toEqual({ keyframes: [], transitions: [] })
  })
})

test("shows what a session asks over a phone's keys while it asks, there at once, and gone at once once answered", async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await page.getByRole('tab', { name: 'Screen' }).click()
  await expect(inkOf(page)).toContainText('ready')
  const arriving = seen(page, '.p-inkbar > .strip')
  person(`tmag send ${api.session} block`)
  expect((await arriving).names).toEqual([])
  await expect(page.locator('.strip .db-kind')).toHaveText('Bash')
  let request = ''
  await expect.poll(() => (request = session(api)?.requests?.[0]?.id ?? '')).not.toBe('')
  person(`tmag answer ${api.session} ${request} allow`)
  await expect(page.locator('.strip')).toHaveCount(0)
  await idle(api)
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
  await page.getByRole('tab', { name: 'Screen' }).click()
  await keyOf(page, 'Escape').click()
  const stale = page.getByRole('status').filter({ hasText: 'Not read again' })
  await expect(stale).toHaveText('Not read again: not now. It shows the screen as it was.')
  await expect(keyOf(page, 'Escape')).toBeDisabled()
  // The two-second reads fail too: the keys wait for one that does not.
  await page.waitForTimeout(2500)
  await expect(keyOf(page, 'Escape')).toBeDisabled()
  failing = false
  await expect(keyOf(page, 'Escape')).toBeEnabled()
  await expect(stale).toHaveCount(0)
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
  await page.getByRole('tab', { name: 'Screen' }).click()
  const before = said(api).length
  await keyOf(page, 'Escape').click()
  await expect(page.getByRole('status').last()).toHaveText(
    'Not typed: the screen changed before it was typed. Look at it again.',
  )
  expect(said(api).length).toBe(before)
})

test('keeps one pane on a phone on its side, which is too short for the sessions beside one', async ({ page }) => {
  await paired(page)
  await page.setViewportSize({ width: 844, height: 390 })
  await page.goto(`/#/s/${api.session}/screen`)
  await expect(inkOf(page)).toContainText('ready')
  // The screen takes the whole window, its keys under it, and goes back to the sessions.
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible()
  await expect(page.locator('.d-list')).toHaveCount(0)
  expect((await page.locator('.p-page.on-ink').boundingBox())?.width).toBe(844)
  if (serves('keys')) await expect(keyOf(page, 'Enter')).toBeInViewport()
  // As tall as a tablet on its side, the sessions are beside it.
  await page.setViewportSize({ width: 844, height: 600 })
  await expect(page.locator('.d-list')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
  await expect(page.locator('.ink-device')).toBeVisible()
  const list = await page.locator('.d-list').boundingBox()
  const stage = await page.locator('.d-stage').boundingBox()
  expect(stage?.x).toBe((list?.x ?? 0) + (list?.width ?? 0))
  expect((stage?.x ?? 0) + (stage?.width ?? 0)).toBe(844)
})

// The shell draws a phone's page in place of a desk's stage: the line
// drawn in its place keeps what it held, and the focus.
test('keeps what is typed into a screen, and the focus, as the window loses the room for the sessions beside it', async ({
  page,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  await paired(page)
  await page.setViewportSize({ width: 970, height: 630 })
  await page.goto(`/#/s/${api.session}/screen`)
  await expect(page.locator('.d-list')).toBeAttached()
  const type = lineOf(page)
  await type.fill('typed beside the sessions')
  await expect(type).toBeFocused()
  // The window loses the height for two.
  await page.setViewportSize({ width: 970, height: 548 })
  await expect(page.locator('.d-list')).toHaveCount(0)
  await expect(page.locator('.p-inkbar')).toBeVisible()
  await expect(type).toHaveValue('typed beside the sessions')
  await expect(type).toBeFocused()
  await page.setViewportSize({ width: 970, height: 630 })
  await expect(page.locator('.d-list')).toBeAttached()
  await expect(page.locator('.ink-device')).toBeVisible()
  await expect(type).toHaveValue('typed beside the sessions')
  await expect(type).toBeFocused()
})

test("puts the agent's quit command in its screen's line, which ends it once the person sends it", async ({ page }) => {
  test.skip(!serves('keys') || !fakes('quit'), 'the fake agent quits on /quit after 0.8.0')
  const session = '0f000000-0000-7000-8000-00000000000f'
  const ending = await another('ending', session)
  try {
    await paired(page)
    await page.goto(`/#/s/${session}`)
    // From the keyboard, End leaves the focus on More: the line holds the
    // command without bringing up a phone's keyboard over the screen.
    const more = page.getByRole('button', { name: 'More', exact: true })
    await more.click()
    await page.getByRole('menuitem', { name: 'End Claude Code' }).focus()
    await page.keyboard.press('Enter')
    const line = lineOf(page)
    await expect(line).toHaveValue('/quit')
    expect(new URL(page.url()).hash).toBe(`#/s/${session}/screen`)
    await expect(more).toBeFocused()
    await expect(inkOf(page)).toContainText('ready')
    // It waits there, read after read of the screen, until the person sends it.
    const read = (r: { url(): string }) => new URL(r.url()).searchParams.has('lines')
    await page.waitForResponse(read)
    await page.waitForResponse(read)
    expect(await ending.state()).toBe('idle')
    // The line keeps it while the turns show.
    await page.getByRole('tab', { name: 'Turns' }).click()
    await expect(line).toHaveCount(0)
    await page.getByRole('tab', { name: 'Screen' }).click()
    await expect(line).toHaveValue('/quit')
    await keyOf(page, 'Enter').click()
    await expect.poll(ending.state, { timeout: 15_000 }).toBeUndefined()
    await expect(page.getByText('This session is not running')).toBeVisible()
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
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'End Claude Code' }).click()
    await expect(lineOf(page)).toHaveValue('/quit')
    await expect(inkOf(page)).toContainText('unsent terminal draft')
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
    const { held, go } = hold()
    await page.route(
      (url) => url.pathname === '/v2/act',
      async (route) => {
        const response = await route.fetch()
        await held
        await route.fulfill({ response })
      },
    )
    await page.goto(`/#/s/${session}/screen`)
    const type = lineOf(page)
    const enter = keyOf(page, 'Enter')
    await expect(enter).toBeEnabled()
    await type.fill('sent once')
    await enter.click()
    const sent = () => said({ ...api, name: 'typed' }).filter((l) => l === 'sent once').length
    await expect.poll(sent, { timeout: 15_000 }).toBe(1)
    // Shown anew meanwhile, the screen does not offer the line again.
    await page.getByRole('tab', { name: 'Turns' }).click()
    await page.getByRole('tab', { name: 'Screen' }).click()
    await expect(enter).toBeDisabled()
    // On their way, the keys keep their look, and a light runs along the
    // edge over them.
    const bar = page.locator('.p-inkbar')
    await expect(bar).toHaveClass(/\bbusy\b/)
    const light = await bar.evaluate((e) => {
      const s = getComputedStyle(e, '::before')
      return { animation: s.animationName, top: s.top, left: s.left, right: s.right }
    })
    expect(light).toEqual({ animation: 'keys-on-their-way', top: '-1px', left: '0px', right: '0px' })
    expect(await enter.evaluate((e) => getComputedStyle(e).opacity)).toBe('1')
    go()
    await expect(type).toHaveValue('')
    await expect(enter).toBeEnabled({ timeout: 15_000 })
    await expect(bar).not.toHaveClass(/\bbusy\b/)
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
    const type = lineOf(page)
    await type.fill('a line of my own')
    await page.getByRole('tab', { name: 'Turns' }).click()
    await page.getByRole('button', { name: 'More', exact: true }).click()
    const end = page.getByRole('menuitem', { name: /End Claude Code/ })
    await expect(end).toHaveAttribute('aria-disabled', 'true')
    await expect(end).toContainText('Send or clear the line on its screen first')
    await page.keyboard.press('Escape')
    await page.getByRole('tab', { name: 'Screen' }).click()
    await expect(type).toHaveValue('a line of my own')
    // Cleared, the line takes the command again.
    await type.fill('')
    await page.getByRole('button', { name: 'More', exact: true }).click()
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
    const enter = keyOf(page, 'Enter')
    const type = lineOf(page)
    await expect(enter).toBeEnabled()
    await type.fill('typed before the watch went down')
    // Reads still answer; the watch does not.
    await watch.down()
    await expect(enter).toBeDisabled()
    await expect(type).toBeDisabled()
    // Waiting on the computer, they dim, Enter as every other key, with no
    // light of work.
    await expect(page.locator('.p-inkbar')).not.toHaveClass(/\bbusy\b/)
    const look = (key: Locator) => key.evaluate((e) => getComputedStyle(e).opacity)
    await expect.poll(() => look(enter)).toBe('0.42')
    expect(await look(keyOf(page, 'Tab'))).toBe('0.42')
    // The page says the computer does not answer: the screen says nothing of its own.
    await expect.soft(page.getByText(silence)).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Not read again' })).toHaveCount(0)
    await expect(type).toHaveValue('typed before the watch went down')
    await watch.up()
    await expect(enter).toBeEnabled({ timeout: 20_000 })
    await expect(type).toHaveValue('typed before the watch went down')
    expect(await watched.state()).toBe('idle')
  } finally {
    watched.stop()
  }
})

test("takes a keyboard's keys on a desk's screen once it has the focus, Escape among them, and leaves the page's to the page once Ctrl+] takes them back", async ({
  browser,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4a000000-0000-7000-8000-00000000004a'
  const focused = await another('focused', session)
  try {
    await onDesk(browser, async (page) => {
      const sent = acts(page)
      await page.goto(`/#/s/${session}/screen`)
      const terminal = inkOf(page)
      await expect(terminal).toContainText('ready')
      await expect(terminal).toHaveAttribute('aria-roledescription', 'terminal')
      await expect(keyOf(page, 'Enter')).toBeEnabled()
      const device = page.locator('.ink-device')
      const ring = () => device.evaluate((e) => getComputedStyle(e).outlineColor)
      const accent = await tint(page, '--accent')
      const keys = device.getByText('KEYS', { exact: true })
      const before = await terminal.boundingBox()
      // A click gives it the keyboard, which lights the device's edge, and
      // moves it nowhere.
      await terminal.click()
      await expect(terminal).toBeFocused()
      await expect.poll(ring).toBe(accent)
      await expect(keys).toBeVisible()
      expect(await terminal.boundingBox()).toEqual(before)
      // Keys the page hears elsewhere go to the agent.
      for (const key of ['1', '2', 'y', 'Enter']) await page.keyboard.press(key)
      const lines = () => said({ ...api, name: 'focused' })
      await expect.poll(lines).toContain('12y')
      expect(new URL(page.url()).hash).toBe(`#/s/${session}/screen`)
      // Escape is the agent's too: it interrupts its turn.
      await page.keyboard.press('Escape')
      await expect.poll(() => sent.flat()).toContain('Escape')
      await expect(terminal).toBeFocused()
      // Ctrl+] takes the keyboard back, and the page's keys are the page's again.
      await page.keyboard.press('Control+]')
      await expect(terminal).not.toBeFocused()
      await expect.poll(ring).not.toBe(accent)
      await expect(keys).toHaveCount(0)
      await page.keyboard.press('/')
      await expect(lineOf(page)).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(lineOf(page)).not.toBeFocused()
      // i gives it the keyboard from a keyboard.
      await page.keyboard.press('i')
      await expect(terminal).toBeFocused()
      await page.keyboard.press('3')
      await page.keyboard.press('Enter')
      await expect.poll(lines).toContain('3')
      // The key at the end of the keys takes it back, and gives it again.
      await page.getByRole('button', { name: 'Release' }).click()
      await expect(terminal).not.toBeFocused()
      await page.getByRole('button', { name: 'Capture' }).click()
      await expect(terminal).toBeFocused()
      expect(new URL(page.url()).hash).toBe(`#/s/${session}/screen`)
    })
  } finally {
    focused.stop()
  }
})

test('leaves text selected on the screen to copy, and types ^C where none is', async ({ browser }) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4b000000-0000-7000-8000-00000000004b'
  const copied = await another('copied', session)
  try {
    await onDesk(browser, async (page) => {
      await page.goto(`/#/s/${session}/screen`)
      const terminal = inkOf(page)
      await expect(terminal).toContainText('ready')
      await expect(keyOf(page, 'Enter')).toBeEnabled()
      // A drag over its rows selects them, and the selection stays.
      const box = await terminal.boundingBox()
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
      const sent = acts(page)
      await page.keyboard.press('Control+c')
      expect(await selected()).toContain('rea')
      await page.keyboard.press('7')
      await page.keyboard.press('Enter')
      await expect.poll(() => said({ ...api, name: 'copied' })).toContain('7')
      await expect.poll(() => sent.flat()).toEqual(['7', 'Enter'])
      // With nothing selected, ^C goes to the agent, which its terminal stops.
      await page.evaluate(() => getSelection()?.removeAllRanges())
      await page.keyboard.press('Control+c')
      await expect.poll(() => sent.flat()).toEqual(['7', 'Enter', 'C-c'])
    })
  } finally {
    copied.stop()
  }
})

test("goes to the line over the screen's keys with /, and puts there what the agent's keys do not type, and what is pasted", async ({
  browser,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4c000000-0000-7000-8000-00000000004c'
  const lined = await another('lined', session)
  try {
    await onDesk(browser, async (page) => {
      // As a tmag that lists no keys says: it types no letter.
      await page.route('**/v2/info', (route) => infoAs(route, { keys: undefined }))
      await page.goto(`/#/s/${session}/screen`)
      const terminal = inkOf(page)
      const type = lineOf(page)
      await expect(terminal).toContainText('ready')
      await expect(keyOf(page, 'Enter')).toBeEnabled()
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
      // While the person is not typing in it, it says what it holds is not sent.
      await terminal.focus()
      await expect(page.getByText('staged, not sent')).toBeVisible()
      // What is pasted on the screen goes there too, for the person to send.
      await terminal.evaluate((e) => {
        const data = new DataTransfer()
        data.setData('text/plain', ' pasted')
        e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      })
      await expect(type).toBeFocused()
      await expect(type).toHaveValue('a1 pasted')
      await expect(page.getByText('staged, not sent')).toHaveCount(0)
      await page.keyboard.press('Enter')
      await expect.poll(() => said({ ...api, name: 'lined' })).toContain('a1 pasted')
      await expect(type).toHaveValue('')
    })
  } finally {
    lined.stop()
  }
})

test('sends the keys pressed on the screen while keys are on their way after them, in one action', async ({
  browser,
}) => {
  test.skip(!serves('keys'), 'tmag types keys after 0.7.0')
  const session = '4d000000-0000-7000-8000-00000000004d'
  const burst = await another('burst', session)
  try {
    await onDesk(browser, async (page) => {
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
      const terminal = inkOf(page)
      await expect(terminal).toContainText('ready')
      await expect(keyOf(page, 'Enter')).toBeEnabled()
      await terminal.click()
      // The first goes at once; its receipt is held while more are pressed.
      await page.keyboard.press('1')
      await expect.poll(() => sent.length).toBe(1)
      for (const key of ['2', '3', '4']) await page.keyboard.press(key)
      await expect(keyOf(page, 'Enter')).toBeDisabled()
      go()
      await expect.poll(() => sent).toEqual([['1'], ['2', '3', '4']])
      await page.keyboard.press('Enter')
      await expect.poll(() => said({ ...api, name: 'burst' })).toContain('1234')
      expect(sent).toEqual([['1'], ['2', '3', '4'], ['Enter']])
    })
  } finally {
    burst.stop()
  }
})
