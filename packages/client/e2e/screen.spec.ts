import { appendFileSync } from 'node:fs'
import { expect, type Locator } from '@playwright/test'
import {
  another,
  api,
  docs,
  hold,
  infoAs,
  open,
  paired,
  picked,
  quiet,
  row,
  seamOf,
  silent,
  stalled,
  startIn,
  test,
  watchable,
} from './helpers'
import { fakes, paneOf, person, said, serves, session, titles, tmux } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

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
