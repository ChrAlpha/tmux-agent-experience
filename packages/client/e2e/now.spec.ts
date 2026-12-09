import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page } from '@playwright/test'
import {
  ago,
  another,
  api,
  desktop,
  docs,
  idle,
  inbox,
  open,
  ops,
  paired,
  placesAs,
  quiet,
  row,
  rowsListed,
  runsAs,
  seen,
  tap,
  test,
  web,
} from './helpers'
import {
  type Agent,
  earlier,
  fakes,
  fresh,
  paneOf,
  person,
  said,
  serves,
  session,
  startable,
  startServe,
  stopServe,
  tmux,
} from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

/** The section of the list a session's row stands in, by its name. */
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

/**
 * What a row says, on a line of its own, of how its session ties to
 * another: these words, then that session named as its own row names it.
 */
async function tied(from: Locator, words: string, to: Locator) {
  const tie = from.locator('.row-tie')
  await expect(tie).toContainText(`${words} `, { timeout: 15_000 })
  const name = tie.locator('.row-tie-n')
  await expect
    .poll(async () => (await name.textContent()) === (await to.locator('.row-title').textContent()))
    .toBe(true)
}

/** Shows the sessions that rest, which the list folds under a count until the person shows them, once they have unfolded whole. */
async function unfold(page: Page) {
  const fold = region(page, 'Idle').getByRole('button', { expanded: false })
  await expect(region(page, 'Idle')).toBeVisible()
  if (await fold.count()) await fold.click()
  await expect(region(page, 'Idle').getByRole('button', { expanded: true })).toBeVisible()
  await region(page, 'Idle')
    .locator('.fold')
    .evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)).then(() => undefined))
}

/** Groups the list as the person picks from its menu. */
async function group(page: Page, by: 'State' | 'Project' | 'Team' | 'Computer') {
  await page.getByRole('button', { name: /^Group by / }).click()
  await page.getByRole('menuitemradio', { name: by }).click()
  await expect(page.getByRole('button', { name: `Group by ${by}` })).toBeVisible()
}

/** A place agents left, by its directory, in the list. */
const place = (page: Page, dir: string, at = '') =>
  page.locator('li.row-place', {
    has: page.locator(`a.row-link[href="#/${at ? `${at}/` : ''}d/${encodeURIComponent(dir)}"]`),
  })

// watch records in the page, from now on, the rows it moves by Web
// Animations, by the sessions their links open, and how many times a frame
// found an animation of more than a millisecond.
const watch = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { moved: string[]; long: number }
    w.moved = []
    w.long = 0
    const look = () => {
      for (const a of document.getAnimations()) {
        if (Number(a.effect?.getComputedTiming().duration) > 1) w.long++
        const fx = a.effect instanceof KeyframeEffect ? a.effect : null
        const el = fx?.target
        if (!(el instanceof HTMLElement) || !el.matches('li.row')) continue
        if (!fx?.getKeyframes().some((k) => 'transform' in k)) continue
        const href = el.querySelector('a.row-link')?.getAttribute('href') ?? ''
        if (!w.moved.includes(href)) w.moved.push(href)
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })

/** What watch recorded. */
const watched = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { moved: string[]; long: number }
    return { moved: w.moved, long: w.long }
  })

// drift follows an agent's row in the page for a while, frame by frame as
// each was drawn, wherever the list puts it, and gives how far its top
// strayed from where it was first.
const drift = (page: Page, a: Agent, ms: number) =>
  page.evaluate(
    ([id, ms]) =>
      new Promise<number>((done) => {
        const end = performance.now() + ms
        let top: number | undefined
        let most = 0
        const look = () => {
          const link = document.querySelector(`li.row a.row-link[href$="s/${id}"]:not([inert] *)`)
          if (link) {
            const y = link.getBoundingClientRect().top
            top ??= y
            most = Math.max(most, Math.abs(y - top))
          }
          if (performance.now() < end) requestAnimationFrame(() => setTimeout(look))
          else done(most)
        }
        look()
      }),
    [a.session, ms] as const,
  )

/** Answers what an agent asks, once tmag lists it, as the person does from tmux, and waits for the agent to have it. */
async function allow(a: Agent) {
  let req = ''
  await expect.poll(() => (req = session(a)?.requests?.[0]?.id ?? '')).not.toBe('')
  person(`tmag answer ${a.session} ${req} allow`, a.at)
  await expect.poll(() => said(a).at(-1)).toBe('hook:allow')
}

test('finds the list where the person left it', async ({ page }) => {
  await paired(page)
  await page.setViewportSize({ width: 393, height: 320 })
  // A link to the projects, which the list now holds, opens the list.
  await page.goto('/#/projects')
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible()
  await unfold(page)
  const list = page.locator('.p-body.p-now')
  const last = page.locator('li.row a.row-link[href*="/s/"]').last()
  await expect(row(page, docs)).toBeVisible()
  const at = await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    return el.scrollTop
  })
  expect(at).toBeGreaterThan(0)
  await last.click()
  await expect(page).toHaveURL(/#\/(\w+\/)?s\//)
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible()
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
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'unseen', { timeout: 15_000 })
  await expect(icon).toHaveAttribute('href', '/favicon-waiting.svg')
  await expect(page).toHaveTitle('(1) tmag')
  person(`tmag send ${api.session} block`)
  await expect(row(page, api)).toHaveAttribute('data-glyph', 'blocked', { timeout: 15_000 })
  await expect(icon).toHaveAttribute('href', '/favicon-blocked.svg')
  await expect(page).toHaveTitle('(2) tmag')
  // Answered, it ends a turn the person has not seen end either.
  await allow(api)
  await idle(api)
  await expect(row(page, api)).toHaveAttribute('data-glyph', 'unseen')
  await expect(icon).toHaveAttribute('href', '/favicon-waiting.svg')
  await expect(page).toHaveTitle('(2) tmag')
  for (const href of ['/favicon-blocked.svg', '/favicon-waiting.svg']) {
    const res = await page.request.get(href)
    expect(res.ok()).toBe(true)
    expect(res.headers()['content-type']).toContain('image/svg+xml')
  }
})

test('marks a turn that ended unseen until the session is opened', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  await unfold(page)
  const apiRow = row(page, api)
  await expect(apiRow).toHaveAttribute('data-glyph', 'idle')
  person(`tmag send ${api.session} 'done while away'`)
  await expect(apiRow).toHaveAttribute('data-glyph', 'unseen', { timeout: 15_000 })
  await expect(region(page, 'Needs you').locator(apiRow)).toHaveCount(1)
  await expect(apiRow.locator('.row-meta')).toContainText('finished')
  await expect(page).toHaveTitle('(1) tmag')
  await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', '/favicon-waiting.svg')
  await tap(page, api)
  await expect(page).toHaveURL(new RegExp(`s/${api.session}$`))
  await expect(page.getByText('answered: done while away')).toBeVisible()
  await page.goBack()
  await expect(apiRow).toHaveAttribute('data-glyph', 'idle')
  await expect(page).toHaveTitle('tmag')
  await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', '/favicon.svg')
  await page.reload()
  await unfold(page)
  await expect(apiRow).toHaveAttribute('data-glyph', 'idle')
})

test('says under its title whom an agent works for and whom it waits on', async ({ page }) => {
  test.skip(!serves('start'), 'tmag records asks where it starts agents, after 0.7.0')
  await paired(page)
  await page.goto('/')
  tmux('send-keys', '-t', `main:${api.name}`, `tmag send ${web.session} --reply review the parser`, 'Enter')
  await tied(row(page, web), 'owes a reply to', row(page, api))
  await idle(web)
  tmux('send-keys', '-t', `main:${web.name}`, `tmag reply ${api.session} done`, 'Enter')
  await expect(row(page, web).locator('.row-tie')).toHaveCount(0, { timeout: 15_000 })
})

test('leaves a turn that answered an agent to that agent, and counts the turn of the one that asked', async ({
  page,
}) => {
  test.skip(!fresh() || !fakes('sleep'), 'tmag says which turn answered an agent after 0.8.0')
  await paired(page)
  await page.goto('/')
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  await unfold(page)
  // api asks web, and waits in its own tool for the answer web's turn ends with.
  tmux('send-keys', '-t', `main:${api.name}`, `tmag send ${web.session} --wait -- sleep on a review`, 'Enter')
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'working', { timeout: 15_000 })
  await tied(row(page, web), 'working for', row(page, api))
  await tied(row(page, api), 'waits for', row(page, web))
  tmux('send-keys', '-t', `main:${web.name}`, '/end', 'Enter')
  // web's turn answered api: it waits on api, not on the person; api's own
  // turn, which the person typed, waits on them once it ends.
  await tied(row(page, web), 'answered', row(page, api))
  const waits = region(page, 'Needs you')
  await expect(waits.locator(row(page, api))).toHaveCount(1, { timeout: 15_000 })
  await expect(waits.locator(row(page, web))).toHaveCount(0)
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'idle')
  await expect(page).toHaveTitle('(1) tmag')
  await page.reload()
  await unfold(page)
  await tied(row(page, web), 'answered', row(page, api))
  await expect(waits.locator(row(page, web))).toHaveCount(0)
  await expect(page).toHaveTitle('(1) tmag')
})

test('says the tool a working agent has run for a minute or more', async ({ page }) => {
  test.skip(!fresh() || !fakes('sleep'), 'tmag lists what sessions run after 0.8.0')
  // What tmag reads of docs says it has run its tests for two minutes.
  await runsAs(page, (s, at) =>
    s.id === docs.session ? { ...s, calls: [{ tool: 'Bash', since: ago(at, 2 * 60_000) }] } : s,
  )
  await paired(page)
  await page.goto('/')
  person(`tmag send ${docs.session} 'sleep while its tests run'`)
  const meta = row(page, docs).locator('.row-meta')
  await expect(meta.locator('.step')).toHaveText('Bash 2m', { timeout: 20_000 })
  await expect(meta).not.toContainText('working')
  await expect(region(page, 'Working').locator(row(page, docs))).toHaveCount(1)
  tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  await expect(meta.locator('.step')).toHaveCount(0, { timeout: 15_000 })
})

test("follows in a working session's row what its agent last wrote on its way", async ({ page }) => {
  test.skip(!earlier() || !fakes('say'), 'tmag gives what an agent wrote on its way to a reply after 0.11.0')
  // An agent that writes on its way calls a tool, whose hook tmag hears;
  // the fake agent runs none, so tmag says it heard from it at each read of
  // what sessions run.
  await runsAs(page, (s, at) => (s.id === docs.session ? { ...s, last_hook_at: new Date(at).toISOString() } : s))
  await paired(page)
  await page.goto('/')
  person(`tmag send ${docs.session} 'sleep reading the parser'`)
  try {
    const word = row(page, docs).locator('.row-word')
    await expect(word).toHaveText('reading the parser', { timeout: 20_000 })
    // It takes one line.
    const box = await word.evaluate((e) => ({
      height: e.getBoundingClientRect().height,
      line: Number.parseFloat(getComputedStyle(e).lineHeight),
    }))
    expect(Math.abs(box.height - box.line)).toBeLessThan(0.1)
    tmux('send-keys', '-t', `main:${docs.name}`, '/say running the tests', 'Enter')
    await expect(word).toHaveText('running the tests', { timeout: 20_000 })
    tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
    await idle(docs)
    await expect(word).toHaveCount(0)
  } finally {
    if (session(docs)?.state === 'working') tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  }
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
  const quiet = row(page, docs).locator('.row-meta .step.quiet')
  await expect(quiet).toHaveText('quiet 7m', { timeout: 20_000 })
  await expect(quiet).toHaveAttribute('title', 'A guess: it may still be working')
  // It works, as far as tmag knows: the list neither counts it nor says it waits.
  await expect(row(page, docs)).toHaveAttribute('data-glyph', 'quiet')
  await expect(region(page, 'Working').locator(row(page, docs))).toHaveCount(1)
  await expect(region(page, 'Needs you')).toHaveCount(0)
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  await expect(page).toHaveTitle('tmag')
  tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  await idle(docs)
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
    const it = place(page, old)
    await expect(region(page, 'Left behind').locator(it)).toBeVisible({ timeout: 15_000 })
    await expect(it.locator('.row-title')).toHaveText('lab · old')
    await expect(it.locator('.dirty')).toHaveText('1 uncommitted', { timeout: 15_000 })
    await expect(it.locator('.row-meta')).toHaveText(/(^| · )(now|\dm ago)$/)
    // Agents come back to it, with the page open: one commits what was
    // left, the next leaves more; each time it is left, the row says what
    // that agent left.
    const visit = async (sid: string, work: () => void) => {
      const again = await another('lab-old', sid, {}, old)
      await expect(it).toHaveCount(0, { timeout: 15_000 })
      work()
      tmux('send-keys', '-t', 'main:lab-old', '/quit', 'Enter')
      await expect.poll(again.state, { timeout: 15_000 }).toBeUndefined()
    }
    await visit('2e000000-0000-7000-8000-00000000002e', () =>
      execFileSync(
        'git',
        ['-C', old, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', 'parse'],
        { stdio: 'ignore' },
      ),
    )
    await expect(it).toBeVisible({ timeout: 15_000 })
    await expect(it.locator('.dirty')).toHaveCount(0)
    await visit('3e000000-0000-7000-8000-00000000003e', () =>
      writeFileSync(join(old, 'parse.go'), 'package parse\n\nfunc Parse() {}\n\nfunc Again() {}\n'),
    )
    await expect(it.locator('.dirty')).toHaveText('1 uncommitted', { timeout: 15_000 })
    // Its + starts an agent there; the row opens the place, which starts
    // one there too, or resumes one of the conversations agents had there.
    await it.getByRole('link', { name: 'New agent in lab' }).click()
    await expect(page).toHaveURL(new RegExp(`#/start/${encodeURIComponent(old)}$`))
    await page.goBack()
    await it.locator('a.row-link').click()
    await expect(page).toHaveURL(new RegExp(`#/d/${encodeURIComponent(old)}$`))
    await expect(page.getByRole('heading', { name: 'lab' })).toBeVisible()
    await expect(page.locator('.p-sub')).toContainText('old')
    await expect(page.locator('.p-sub')).toContainText('1 uncommitted')
    // What it left there shows under its head.
    await expect(page.getByText('parse.go').first()).toBeVisible()
    await page.getByRole('button', { name: 'Resume…' }).click()
    await expect(page).toHaveURL(new RegExp(`#/start/${encodeURIComponent(old)}/resume$`))
    await page.goBack()
    await page.getByRole('button', { name: 'Start here' }).click()
    await expect(page).toHaveURL(new RegExp(`#/start/${encodeURIComponent(old)}$`))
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
    await group(page, 'Project')
    tmux('send-keys', '-t', `main:${api.name}`, `tmag start claude --dir ${session(api)?.cwd} --name reviewer`, 'Enter')
    const reviewer = page.locator('li.row', { has: page.locator(`a[href$="s/${sid}"]`) })
    await expect(reviewer.locator('.row-title')).toHaveText('reviewer', { timeout: 20_000 })
    await expect(reviewer.locator('.row-meta .tag')).toHaveAttribute('title', 'Claude Code')
    await expect(reviewer).toContainText('started by ')
    // While the session that started it works on, it comes right after it,
    // in its project, set in under it.
    await idle(api)
    person(`tmag send ${api.session} 'sleep while its reviewer looks'`)
    await expect(row(page, api)).toHaveAttribute('data-glyph', 'working', { timeout: 15_000 })
    await expect(reviewer).toHaveClass(/inset/)
    const links = region(page, 'api').locator('li.row .row-link')
    await expect(links).toHaveCount(2)
    await expect(links.nth(0)).toHaveAttribute('href', new RegExp(`s/${api.session}$`))
    await expect(links.nth(1)).toHaveAttribute('href', new RegExp(`s/${sid}$`))
    // By team, too, under it, whatever project it runs in.
    await group(page, 'Team')
    const team = region(page, 'Teams').locator('li.row .row-link')
    await expect(team).toHaveCount(2)
    await expect(team.nth(0)).toHaveAttribute('href', new RegExp(`s/${api.session}$`))
    await expect(team.nth(1)).toHaveAttribute('href', new RegExp(`s/${sid}$`))
    await expect(region(page, 'Teams').locator('.sec-n')).toHaveText('1')
    await expect(region(page, 'On their own').locator(row(page, docs))).toHaveCount(1)
    await reviewer.locator('.row-link').click()
    await expect(page).toHaveURL(new RegExp(`s/${sid}$`))
  } finally {
    started.stop()
    tmux('send-keys', '-t', `main:${api.name}`, '/end', 'Enter')
  }
})

test('sets a session an agent started under it as the list starts, and says on a line of its own how they tie', async ({
  page,
  browser,
}) => {
  test.skip(!fresh() || !serves('start') || !fakes('sleep'), 'tmag records who started a session after 0.8.0')
  const sid = '0d200000-0000-7000-8000-00000000002d'
  const started = startable({ FAKE_SESSION: sid, FAKE_HOOKS: '1' })
  const reviewer = (p: Page) => p.locator('li.row', { has: p.locator(`a[href$="s/${sid}"]`) })
  // whole says whether all of an element shows, inside the line it stands on.
  const whole = (at: Locator) =>
    expect
      .poll(() =>
        at.evaluate((e) => {
          const line = (e.closest('.row-tie') as HTMLElement).getBoundingClientRect()
          const it = e.getBoundingClientRect()
          return e.scrollWidth <= e.clientWidth && it.left >= line.left && it.right <= line.right + 0.5
        }),
      )
      .toBe(true)
  try {
    await paired(page)
    await page.goto('/')
    const cwd = session(api)?.cwd
    const at = `main:${api.name}`
    tmux('send-keys', '-t', at, `tmag start claude --dir ${cwd} --name reviewer --reply sleep on it`, 'Enter')
    await expect(reviewer(page)).toHaveAttribute('data-glyph', 'working', { timeout: 20_000 })
    await idle(api)
    tmux('send-keys', '-t', at, `tmag send ${web.session} --reply sleep on the parser`, 'Enter')
    await expect(row(page, web)).toHaveAttribute('data-glyph', 'working', { timeout: 15_000 })
    await idle(api)
    person(
      `tmag send ${api.session} 'sleep while its reviewers look over every label of the page for one off its middle'`,
    )
    await expect(row(page, api)).toHaveAttribute('data-glyph', 'working', { timeout: 15_000 })
    // By state, as the list starts, a session comes right after the session
    // that started it while both work, set in, which says it started it only
    // to what reads the page aloud; one it asked and did not start keeps its
    // own place.
    const desk = await desktop(browser)
    await desk.page.goto('/')
    for (const p of [page, desk.page]) {
      const links = region(p, 'Working').locator('li.row .row-link')
      await expect(links).toHaveCount(3, { timeout: 15_000 })
      await expect(links.nth(0)).toHaveAttribute('href', new RegExp(`s/${api.session}$`))
      await expect(links.nth(1)).toHaveAttribute('href', new RegExp(`s/${sid}$`))
      await expect(links.nth(2)).toHaveAttribute('href', new RegExp(`s/${web.session}$`))
      await expect(reviewer(p)).toHaveClass(/inset/)
      await expect(row(p, web)).not.toHaveClass(/inset/)
      await expect(reviewer(p).locator('.row-main > .hidden')).toHaveText(/^started by /)
      await expect(reviewer(p).locator('.row-meta')).not.toHaveText(/^\s*·/)
      // How each is tied stands on a line of its own, naming the other as
      // its own row does: how, whole, then the name, cut as its row's title
      // is, then how many more are tied the same way, whole.
      await tied(reviewer(p), 'owes a reply to', row(p, api))
      await tied(row(p, web), 'owes a reply to', row(p, api))
      await whole(reviewer(p).locator('.row-tie-w'))
      await expect(row(p, api).locator('.row-tie')).toContainText(/^asked .+ \+1$/)
      for (const w of await row(p, api).locator('.row-tie-w').all()) await whole(w)
    }
    await desk.context.close()
  } finally {
    started.stop()
    tmux('send-keys', '-t', `main:${web.name}`, '/end', 'Enter')
    tmux('send-keys', '-t', `main:${api.name}`, '/end', 'Enter')
    await idle(web)
    tmux('send-keys', '-t', `main:${web.name}`, `tmag reply ${api.session} done`, 'Enter')
  }
})

test('names a session by the window the person named, and its agent beside', async ({ page }) => {
  test.skip(!fresh(), "tmag names a pane's window after 0.8.0")
  await paired(page)
  await page.goto('/')
  await unfold(page)
  tmux('rename-window', '-t', `main:${web.name}`, 'reviewer-1')
  try {
    const it = row(page, web)
    await expect(it.locator('.row-title')).toHaveText('reviewer-1', { timeout: 15_000 })
    await expect(it.locator('.row-meta .tag')).toHaveAttribute('title', 'Codex')
    await expect(it.locator('.row-meta .tag [aria-hidden]')).toHaveText('codex')
    // Among what waits on the person, its project says where it runs.
    person(`tmag send ${web.session} 'ended under its name'`)
    await expect(it).toHaveAttribute('data-glyph', 'unseen', { timeout: 15_000 })
    await expect(it.locator('.row-title')).toHaveText('reviewer-1')
    await expect(it.locator('.row-meta')).toContainText('web')
    await expect(it.locator('.row-meta')).toContainText('finished')
  } finally {
    tmux('rename-window', '-t', 'main:reviewer-1', web.name)
  }
  // Unnamed, it is called by what its last turn was asked.
  await expect(row(page, web).locator('.row-title')).toHaveText('ended under its name', { timeout: 15_000 })
})

test('goes down and up the sessions with j and k beside the list, opening each in place of the last', async ({
  browser,
}) => {
  const { page, context } = await desktop(browser)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, web)).toBeVisible()
  const rows = await rowsListed(page)
  expect(rows.length).toBeGreaterThanOrEqual(3)
  const opened = (href = '') => page.locator(`.d-list li.row a.row-link[aria-current=page][href="${href}"]`)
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
  await context.close()
})

test('goes down and up the rows with j and k on a phone with a keyboard, which Enter opens', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, web)).toBeVisible()
  const rows = await rowsListed(page)
  expect(rows.length).toBeGreaterThanOrEqual(3)
  await page.keyboard.press('j')
  await page.keyboard.press('j')
  await page.keyboard.press('j')
  await page.keyboard.press('k')
  await expect(page.locator(`li.row a.row-link[href="${rows[1]}"]`)).toBeFocused()
  await expect(page).toHaveURL(inbox)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`${rows[1]}$`))
})

test('keeps what was seen of the other sessions while the computer is slow to say which it is', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  person(`tmag send ${api.session} 'first unseen'`)
  person(`tmag send ${web.session} 'second unseen'`)
  await expect(row(page, api)).toHaveAttribute('data-glyph', 'unseen', { timeout: 15_000 })
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'unseen', { timeout: 15_000 })
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue()
    },
  )
  await open(page, api)
  await expect(page.getByText('answered: first unseen')).toBeVisible()
  await page.goBack()
  await unfold(page)
  await expect(row(page, api)).toHaveAttribute('data-glyph', 'idle')
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'unseen')
})

test('sees a turn that ended while the page was hidden only once it shows', async ({ page }) => {
  test.skip(!fakes('sleep'), 'the fake agent holds a turn on sleep after 0.7.0')
  const hide = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await paired(page)
  await page.goto('/')
  await unfold(page)
  await tap(page, web)
  await hide(true)
  person(`tmag send ${web.session} 'while away'`)
  await expect(page.getByText('answered: while away', { exact: true })).toBeVisible({ timeout: 15_000 })
  await page.goBack()
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'unseen', { timeout: 15_000 })

  await tap(page, web)
  person(`tmag send ${web.session} 'sleep while away again'`)
  // The page knows the turn ran, and then that it ended, before it shows
  // again: one that ends as it leaves is not seen, and the idle from before
  // the turn says nothing of it.
  await expect(page.getByRole('banner').getByText(/^working\b/)).toBeVisible({ timeout: 15_000 })
  tmux('send-keys', '-t', `main:${web.name}`, '/end', 'Enter')
  await expect(page.getByRole('banner').getByText(/^idle\b/)).toBeVisible({ timeout: 15_000 })
  await hide(false)
  await page.goBack()
  await unfold(page)
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'idle')
})

test('lists what asks the longest waiting first, and goes on to it in that order, then to what ended unseen', async ({
  page,
}) => {
  await paired(page, '', 'two')
  await page.goto('/')
  await expect(page.getByText('Nothing waits on you.')).toBeVisible()
  person(`tmag send ${web.session} 'ended unseen'`)
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'unseen', { timeout: 15_000 })
  // The second computer's agent asks first, and the first's a second
  // later: tmag says since when to the second.
  person(`tmag send ${ops.session} block`, 'two')
  await expect(row(page, ops)).toHaveAttribute('data-glyph', 'blocked', { timeout: 15_000 })
  await expect.poll(() => Date.now() - Date.parse(session(ops)?.since ?? '')).toBeGreaterThan(1_000)
  person(`tmag send ${api.session} block`)
  await expect(row(page, api)).toHaveAttribute('data-glyph', 'blocked', { timeout: 15_000 })
  const waits = () =>
    region(page, 'Needs you')
      .locator('li.row a.row-link')
      .evaluateAll((links) => links.map((a) => a.getAttribute('href')))
  await expect.poll(waits).toEqual([`#/two/s/${ops.session}`, `#/s/${api.session}`, `#/s/${web.session}`])
  // What each asks says so after where it runs, and what only ended that it finished.
  await expect(row(page, ops).locator('.row-meta')).toContainText('Bash')
  await expect(row(page, web).locator('.row-meta')).toContainText('finished')
  // The way on follows the list: from what asked first to what asked
  // after it, and from there to what ended unseen.
  for (const [from, to] of [
    [ops, api],
    [api, web],
  ] as const) {
    await open(page, from)
    await expect(page).toHaveTitle('(3) tmag')
    await page.keyboard.press('n')
    await expect(page).toHaveURL(new RegExp(`#/s/${to.session}$`))
  }
  await allow(api)
  await allow(ops)
})

test('opens what waits first from the foot of the phone list, to review one after another', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  const foot = page.locator('.p-bottom')
  await expect(foot.getByRole('button', { name: 'Nothing waits on you.' })).toBeDisabled()
  person(`tmag send ${web.session} 'ended unseen'`)
  await expect(foot.getByRole('button', { name: 'Review 1' })).toBeVisible({ timeout: 15_000 })
  person(`tmag send ${api.session} block`)
  const review = foot.getByRole('button', { name: 'Review 2' })
  await expect(review).toBeVisible({ timeout: 15_000 })
  await review.click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await allow(api)
})

test('folds the sessions that rest under their count, until the person shows them', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  const rest = region(page, 'Idle')
  const fold = rest.getByRole('heading').getByRole('button', { expanded: false })
  await expect(fold).toHaveText(/^Idle\s*3$/)
  await expect(rest.locator('li.row')).toHaveCount(0)
  // Its head is the one way to fold and show them, and keeps its place and
  // its form either way: only its chevron turns.
  const head = rest.getByRole('heading')
  const name = rest.locator('.sec-l')
  const folded = [await head.boundingBox(), await name.boundingBox()]
  // They unfold from nothing, and fold back to it, over frames.
  const opens = seen(page, 'section[aria-label="Idle"] .fold')
  await fold.click()
  expect((await opens).names).toContain('fold-open')
  await expect(rest.locator('li.row')).toHaveCount(3)
  await expect(rest.getByRole('heading').getByRole('button', { expanded: true })).toHaveText(/^Idle\s*3$/)
  expect([await head.boundingBox(), await name.boundingBox()]).toEqual(folded)
  for (const a of [api, web, docs]) await expect(rest.locator(row(page, a))).toHaveAttribute('data-glyph', 'idle')
  // A session that works leaves them, and comes back once it rests; the
  // section it goes to names itself where Idle does.
  person(`tmag send ${docs.session} 'sleep for a while'`)
  const working = region(page, 'Working')
  await expect(working.locator(row(page, docs))).toHaveCount(1, { timeout: 15_000 })
  await expect(rest.locator('li.row')).toHaveCount(2)
  expect((await working.locator('.sec-l').boundingBox())?.x).toBe((await name.boundingBox())?.x)
  tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  await idle(docs)
  const folds = seen(page, 'section[aria-label="Idle"] .fold.out')
  await rest.getByRole('button', { expanded: true }).click()
  const folding = await folds
  expect(folding.names).toContain('fold-close')
  expect(folding.height).toBeGreaterThan(0)
  expect(folding.inert).toBe(true)
  await expect(rest.locator('li.row')).toHaveCount(0)
  await expect(fold).toBeVisible()
})

test('carries a row to the section its session goes to, from where it was, as a section grows in and folds away', async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  await unfold(page)
  const rest = region(page, 'Idle')
  await expect(rest.locator(row(page, docs))).toHaveCount(1)
  await watch(page)
  // Working grows in from nothing as its first row comes, which goes there
  // from where it was among what rests.
  const grows = seen(page, '.fold:has(> .fold-in > section[aria-label="Working"])')
  await page.evaluate(() => 0)
  person(`tmag send ${docs.session} 'sleep for a while'`)
  expect((await grows).names).toContain('fold-open')
  const working = region(page, 'Working')
  await expect(working.locator(row(page, docs))).toHaveCount(1, { timeout: 15_000 })
  expect((await watched(page)).moved).toContain(`#/s/${docs.session}`)
  // Its last row gone, to what waits on the person as its turn ends unseen,
  // it folds away over frames, taking nothing as it goes.
  const goes = seen(page, '.fold.out:has(> .fold-in > section[aria-label="Working"])')
  await page.evaluate(() => 0)
  tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  const gone = await goes
  expect(gone.names).toContain('fold-close')
  expect(gone.inert).toBe(true)
  await expect(region(page, 'Needs you').locator(row(page, docs))).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator('section[aria-label="Working"]')).toHaveCount(0)
  await idle(docs)
})

test('moves no row where the person asks for less motion, and still shows each where it goes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await paired(page)
  await page.goto('/')
  await unfold(page)
  const rest = region(page, 'Idle')
  await expect(rest.locator(row(page, docs))).toHaveCount(1)
  await watch(page)
  person(`tmag send ${docs.session} 'sleep for a while'`)
  await expect(region(page, 'Working').locator(row(page, docs))).toHaveCount(1, { timeout: 15_000 })
  tmux('send-keys', '-t', `main:${docs.name}`, '/end', 'Enter')
  await expect(region(page, 'Needs you').locator(row(page, docs))).toHaveCount(1, { timeout: 15_000 })
  await idle(docs)
  expect(await watched(page)).toEqual({ moved: [], long: 0 })
})

test('keeps the row of a session opened beside the list where it was, under its folded section, as it stops waiting', async ({
  browser,
}) => {
  const { page, context } = await desktop(browser)
  await page.goto('/')
  const rest = region(page, 'Idle')
  const fold = rest.getByRole('heading').getByRole('button', { expanded: false })
  await expect(fold).toHaveText(/^Idle\s*3$/)
  person(`tmag send ${web.session} 'ended unseen'`)
  const it = row(page, web)
  await expect(region(page, 'Needs you').locator(it)).toHaveCount(1, { timeout: 15_000 })
  await expect(fold).toHaveText(/^Idle\s*2$/)
  const strays = drift(page, web, 1500)
  await page.evaluate(() => 0)
  await it.locator('.row-link').click()
  await expect(page).toHaveURL(new RegExp(`#/s/${web.session}$`))
  // Seen, it rests, and what rests counts it, folded as it was; the row
  // stays where the person opened it, under the head, the one open there,
  // which j and k go on from.
  await expect(region(page, 'Needs you')).toHaveCount(0)
  await expect(fold).toHaveText(/^Idle\s*3$/)
  await expect(rest.locator('li.row')).toHaveCount(1)
  await expect(rest.locator(it).locator('.row-link')).toHaveAttribute('aria-current', 'page')
  await expect(rest.locator(it)).toBeVisible()
  expect(await strays).toBeLessThan(2)
  // Another opened, it folds away with what rests.
  await page.goto(`/#/s/${docs.session}`)
  await expect(rest.locator('li.row')).toHaveCount(1)
  await expect(rest.locator(row(page, docs)).locator('.row-link')).toHaveAttribute('aria-current', 'page')
  // Shown and folded again, it stays under the head, and only there: the
  // rows that fold away show it nowhere else.
  await fold.click()
  await expect(rest.locator('li.row')).toHaveCount(3)
  const copy = page.waitForFunction(() => {
    const li = document.querySelector('section[aria-label="Idle"] .fold.out li:has(> [aria-current="page"])')
    return li && getComputedStyle(li).visibility
  })
  await rest.getByRole('heading').getByRole('button', { expanded: true }).click()
  expect(await (await copy).jsonValue()).toBe('hidden')
  await expect(rest.locator('li.row')).toHaveCount(1)
  await expect(rest.locator(row(page, docs))).toBeVisible()
  await context.close()
})

test('shows sessions by project, and starts another agent in one', async ({ page }) => {
  await paired(page, '', 'two')
  await page.goto('/')
  await group(page, 'Project')
  const project = region(page, 'api')
  await expect(project.locator('li.row')).toHaveCount(1)
  await expect(project.locator(row(page, api))).toHaveCount(1)
  await expect(region(page, 'ops')).toContainText('two')
  // The choice holds as the person goes elsewhere and back.
  await tap(page, docs)
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Group by Project' })).toBeVisible()
  if (!serves('start')) return
  await project.getByRole('link', { name: 'New agent in api' }).click()
  await expect(page).toHaveURL(new RegExp(`#/start/${encodeURIComponent(session(api)?.cwd ?? '')}$`))
})

test('keeps projects in their places, by name on each computer, whatever their agents do', async ({ page }) => {
  await paired(page, '', 'two')
  await page.goto('/')
  await group(page, 'Project')
  await expect(region(page, 'ops')).toBeVisible()
  const names = () =>
    page
      .locator('section.sec')
      .evaluateAll((all) =>
        all.map((e) => e.getAttribute('aria-label') ?? '').filter((n) => n !== 'Needs you' && n !== 'Left behind'),
      )
  // Each computer's, in the order the page works with them, by name.
  const before = await names()
  const here = before.slice(0, before.indexOf('ops'))
  expect(here).toEqual([...here].sort((a, b) => a.localeCompare(b)))
  expect(here).toEqual(expect.arrayContaining(['api', 'docs', 'web']))
  expect(before.slice(before.indexOf('ops'))).toEqual(['ops'])
  // One whose agent works keeps its place. One whose only session waits on
  // the person has nothing to list under what waits, and comes back to its
  // place once it waits no more.
  person(`tmag send ${web.session} 'sleep on a long task'`)
  await expect(row(page, web)).toHaveAttribute('data-glyph', 'working', { timeout: 15_000 })
  try {
    person(`tmag send ${api.session} block`)
    await expect(row(page, api)).toHaveAttribute('data-glyph', 'blocked', { timeout: 15_000 })
    expect(await names()).toEqual(before.filter((n) => n !== 'api'))
    await allow(api)
    await idle(api)
    person(`tmag send ${api.session} 'sleep on the next task'`)
    await expect(row(page, api)).toHaveAttribute('data-glyph', 'working', { timeout: 15_000 })
    await expect.poll(names).toEqual(before)
  } finally {
    tmux('send-keys', '-t', paneOf(web).id, '/end', 'Enter')
    tmux('send-keys', '-t', paneOf(api).id, '/end', 'Enter')
  }
})

test('dims the sessions of a computer that stopped answering, as of when it last did', async ({ browser }) => {
  const { page, context } = await desktop(browser, '', 'two')
  await page.goto('/')
  await group(page, 'Computer')
  const two = region(page, 'two')
  await expect(two.locator(row(page, ops))).toHaveCount(1)
  await expect(two.locator('.sec-health')).toHaveText(/^tmag \S+$/)
  await expect(row(page, ops).locator('.row-link')).not.toHaveClass(/is-off/)
  stopServe('two')
  try {
    await expect(row(page, ops).locator('.row-link')).toHaveClass(/is-off/, { timeout: 20_000 })
    await expect(row(page, ops).locator('.row-time')).toHaveText(/^as of \d\d:\d\d$/)
    await expect(two.locator('.sec-health')).toHaveText(/^not answering · as of \d\d:\d\d$/)
    // The computer that answers shows as it did.
    await expect(region(page, 'localhost').locator('.row-link.is-off')).toHaveCount(0)
  } finally {
    startServe('two')
  }
  await expect(row(page, ops).locator('.row-link')).not.toHaveClass(/is-off/, { timeout: 20_000 })
  await context.close()
})

test('says on the stage, before anything is opened, what waits and how to go on to it', async ({ browser }) => {
  const { page, context } = await desktop(browser)
  await page.goto('/')
  const stage = page.locator('.stage-empty')
  await expect(stage.locator('.se-t')).toHaveText('Nothing waits on you.')
  person(`tmag send ${api.session} block`)
  await expect(stage.locator('.se-t')).toHaveText('Nothing open', { timeout: 15_000 })
  await expect(stage.locator('.se-s')).toHaveText('Press n for the next that needs you.')
  // The status line counts it, in words that agree with its count.
  await expect(page.locator('.sl-counts > span').first()).toHaveText('1 needs you')
  await page.keyboard.press('n')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(row(page, api).locator('.row-link')).toHaveAttribute('aria-current', 'page')
  await allow(api)
  await context.close()
})

test('offers a new agent and the places agents ran in where none runs', async ({ page }) => {
  test.skip(!serves('dirs') || !serves('start'), 'tmag lists directories after 0.8.0')
  await quiet(page)
  await paired(page)
  await page.goto('/')
  const empty = page.locator('.empty')
  await expect(empty.locator('.empty-t')).toHaveText('Nothing running.')
  await expect(empty.locator('.empty-s')).toHaveText('Pick up where an agent left off, or start one.')
  // The places are rows a finger takes, nothing in them under 12 px, each
  // with the way to start an agent there.
  const places = region(page, 'Left behind').locator('li.row-place')
  await expect(places.first()).toBeVisible()
  for (const it of await places.all()) {
    expect((await it.locator('.row-link').boundingBox())?.height).toBeGreaterThanOrEqual(44)
    const smallest = await it.evaluate((el) =>
      Math.min(...[...el.querySelectorAll('*')].map((e) => Number.parseFloat(getComputedStyle(e).fontSize))),
    )
    expect(smallest).toBeGreaterThanOrEqual(12)
    await expect(it.getByRole('link', { name: /^New agent in / })).toBeVisible()
  }
  // At the list's foot, the one thing to do there, the size of a finger.
  const start = page.locator('.p-bottom').getByRole('button', { name: 'Start' })
  expect((await start.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await start.click()
  await expect(page).toHaveURL(/#\/start$/)
})

test('folds the places agents left past the first five under the way to show them, which unfolds them from nothing', async ({
  page,
}) => {
  test.skip(!serves('dirs') || !serves('start'), 'tmag lists directories after 0.8.0')
  const at = Date.now()
  await placesAs(page, (places) => ({
    ...places,
    recent: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ dir: `/srv/left-${n}`, at: ago(at, n * 60_000) })),
  }))
  await paired(page)
  await page.goto('/')
  const left = region(page, 'Left behind')
  await expect(left.locator('li.row-place')).toHaveCount(5)
  // The rest grow in from nothing as the way to them folds away.
  const opens = seen(page, 'section[aria-label="Left behind"] .fold:has(li.row-place)')
  const goes = seen(page, 'section[aria-label="Left behind"] .fold.out:has(.row-more)')
  await page.evaluate(() => 0)
  await left.getByRole('button', { name: '2 more' }).click()
  expect((await opens).names).toContain('fold-open')
  expect((await goes).names).toContain('fold-close')
  await expect(left.locator('li.row-place')).toHaveCount(7)
  await expect(left.getByRole('button', { name: '2 more' })).toHaveCount(0)
})

test('says on the stage that nothing runs, with the way to start an agent', async ({ browser }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  const { page, context } = await desktop(browser)
  await quiet(page)
  await page.goto('/')
  const stage = page.locator('.stage-empty')
  await expect(stage.locator('.se-t')).toHaveText('Nothing running')
  await stage.getByRole('button', { name: /^Start an agent/ }).click()
  await expect(page).toHaveURL(/#\/start$/)
  await context.close()
})

test('starts an agent again from the row of a place where none runs now', async ({ page }) => {
  test.skip(!serves('dirs'), 'tmag lists directories after 0.8.0')
  // A place outside the agents' directories, which other tests list.
  const lab = join(process.env.TMAG_E2E_DIR ?? '', 'lab')
  mkdirSync(lab, { recursive: true })
  const ran = await another('lab', '0f000000-0000-7000-8000-00000000000f', {}, lab)
  ran.stop()
  await paired(page)
  await page.goto('/')
  const it = place(page, realpathSync(lab))
  await expect(it.locator('.row-title')).toHaveText('lab', { timeout: 15_000 })
  await it.getByRole('link', { name: 'New agent in lab' }).click()
  await expect(page).toHaveURL(new RegExp(`#/start/${encodeURIComponent(realpathSync(lab))}$`))
})

test('tells of a session that begins to wait on the person while they look at another', async ({ page }) => {
  await paired(page)
  await open(page, docs)
  person(`tmag send ${api.session} block`)
  const toast = page.locator('.toast')
  await expect(toast.locator('.toast-t')).toHaveText(/^\S+ asks permission$/, { timeout: 15_000 })
  await toast.getByRole('link', { name: 'Open' }).click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  // What waits where the person looks is no news.
  await expect(page.locator('.toast')).toHaveCount(0)
  await allow(api)
  await idle(api)
  // Nor where the list shows beside the session, which shows it there.
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page, docs)
  person(`tmag send ${api.session} block`)
  await expect(row(page, api)).toHaveAttribute('data-glyph', 'blocked', { timeout: 15_000 })
  await expect(page.locator('.toast')).toHaveCount(0)
  await allow(api)
})

test('shows the sessions beside the one opened on a wide screen', async ({ browser }) => {
  const { page, context } = await desktop(browser)
  await open(page, api)
  await expect(page.getByRole('heading', { name: 'Now' })).toBeVisible()
  await unfold(page)
  await expect(row(page, docs)).toBeVisible()
  await expect(row(page, api).locator('.row-link')).toHaveAttribute('aria-current', 'page')
  // Its row stays the one open whichever of its lenses shows.
  for (const lens of serves('changes') ? ['Screen', 'Changes'] : ['Screen']) {
    await page.getByRole('tab', { name: lens, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`#/s/${api.session}/${lens.toLowerCase()}$`))
    await expect(row(page, api).locator('.row-link')).toHaveAttribute('aria-current', 'page')
    await expect(row(page, api).locator('.row-link')).toHaveClass(/is-sel/)
  }
  await row(page, docs).locator('.row-link').click()
  await expect(page).toHaveURL(new RegExp(`#/s/${docs.session}$`))
  await expect(row(page, docs).locator('.row-link')).toHaveAttribute('aria-current', 'page')
  await expect(row(page, api).locator('.row-link')).not.toHaveAttribute('aria-current')
  await context.close()
})
