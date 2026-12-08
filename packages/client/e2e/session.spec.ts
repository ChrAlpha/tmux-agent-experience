import { appendFileSync } from 'node:fs'
import { expect, type Locator } from '@playwright/test'
import {
  api,
  atEnd,
  back,
  chevron,
  copied,
  copies,
  desktop,
  docs,
  edgesOf,
  fingered,
  hold,
  idle,
  inbox,
  keylinesOf,
  long,
  open,
  ops,
  paired,
  paragraphs,
  placesAs,
  prompt,
  readUp,
  refuseWhole,
  row,
  settled,
  shownAt,
  tap,
  test,
  turned,
  web,
} from './helpers'
import { addTurn, attach, fakes, paneOf, person, said, serves, session, titles, tmux, tmuxOn } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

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
