import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator } from '@playwright/test'
import {
  ago,
  another,
  api,
  back,
  chevron,
  desktop,
  docs,
  edgesOf,
  idle,
  inbox,
  open,
  ops,
  paired,
  picked,
  prompt,
  quiet,
  ringOf,
  row,
  rowsListed,
  runsAs,
  tap,
  test,
  tint,
  turned,
  washOf,
  web,
} from './helpers'
import { fakes, fresh, paneOf, person, said, serves, session, startable, tmux } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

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
