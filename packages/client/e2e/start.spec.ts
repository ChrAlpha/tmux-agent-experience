import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { expect, type Page } from '@playwright/test'
import {
  api,
  back,
  desktop,
  docs,
  hold,
  inbox,
  notices,
  ops,
  paired,
  picked,
  placesAs,
  repository,
  seen,
  settled,
  stalled,
  startFailed,
  startIn,
  test,
  tint,
} from './helpers'
import { type At, credential, pairingCode, paneOf, redeem, session, startable, tmux } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

/** The start sheet, a dialog over the page that showed. */
const sheet = (page: Page) => page.getByRole('dialog', { name: /^(Start|Resume) an agent$/ })

/** The sheet's Start, or Resume. */
const startButton = (page: Page, name: 'Start' | 'Resume' = 'Start') => page.getByRole('button', { name, exact: true })

/** The agent the sentence names, which opens the agents and templates the computer offers. */
const agentToken = (page: Page) => page.getByRole('button', { name: /^Agent\b/ })

/** The computer the sentence names, where the page works with several. */
const computerToken = (page: Page) => page.getByRole('button', { name: /^Computer .*, change it$/ })

/** The verb the sentence starts with, where the agent resumes: Start, or Resume. */
const verbToken = (page: Page) =>
  page.getByRole('button', { name: /(new conversation|conversation it had), change it$/ })

/** The first prompt. */
const firstPrompt = (page: Page) => page.getByRole('textbox', { name: 'First prompt' })

/** Chooses one of the ways a choice of the sheet may go, by its cell, whose radio is read and not seen. */
const opt = (page: Page, name: string) =>
  page.locator('label.opt', { has: page.getByRole('radio', { name, exact: true }) }).click()

// atOnce watches what selector matches as the person does what act does,
// until it shows or goes and a few frames more, and says whether it came,
// or went, in one frame, with nothing between it and its sheet moving or
// leaving: what shows by itself, rather than by a press that unfolds it, is
// simply there, and simply gone. What it holds may change meanwhile, as a
// read it shows arrives.
async function atOnce(page: Page, selector: string, act: () => Promise<unknown>) {
  const watch = await page.evaluateHandle((selector) => {
    const was = !!document.querySelector(selector)
    let after = 0
    return {
      done: new Promise<boolean>((done) => {
        const look = () => {
          const e = document.querySelector<HTMLElement>(selector)
          for (let a = e; a && !a.matches('.sheet'); a = a.parentElement)
            if (a.matches('.out, [inert]') || a.getAnimations().length) return done(false)
          if ((!!e !== was || after) && ++after > 10) return done(true)
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }),
    }
  }, selector)
  await act()
  return watch.evaluate((w) => w.done)
}

/** Picks an agent or a template from the sentence's agent. */
async function agentPick(page: Page, name: string) {
  await agentToken(page).click()
  await page.getByRole('menuitemradio', { name, exact: true }).click()
  await expect(page.getByRole('menu')).toHaveCount(0)
}

/** Closes the menu a token opened, once its first choice has the keyboard, and leaves the sheet open. */
async function dismiss(page: Page) {
  await expect(page.getByRole('menu').locator('[role^=menuitem]').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(sheet(page)).toBeVisible()
}

/** Picks a computer from the sentence's computer. */
async function computerPick(page: Page, name: string) {
  await computerToken(page).click()
  await page.getByRole('menuitemradio', { name: new RegExp(`^${name}\\b`) }).click()
}

/** Turns the sentence's verb to Resume, or back to Start. */
async function verbPick(page: Page, verb: 'Start' | 'Resume') {
  await verbToken(page).click()
  await page.getByRole('menuitemradio', { name: new RegExp(`^${verb}\\b`) }).click()
}

// pairedTwice gives the page a credential of the first computer at its own
// address and at /again/, a second address of the same computer, as
// pairing it there would have, before the page first loads.
async function pairedTwice(page: Page) {
  const saved = [
    { name: '', credential: await credential() },
    { name: 'again', credential: await redeem(pairingCode(), 'again' as At) },
  ]
  await page.addInitScript((s) => {
    if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
  }, saved)
}

// acts answers every start with a refusal and keeps what each asked.
async function acts(page: Page): Promise<Record<string, unknown>[]> {
  const asked: Record<string, unknown>[] = []
  await page.route(
    (url) => url.pathname.endsWith('/v2/act'),
    (route) => {
      asked.push(route.request().postDataJSON())
      return route.fulfill({
        status: 409,
        json: { schema: 'tmag/v2', error: { code: 'refused:busy', message: 'not now' } },
      })
    },
  )
  return asked
}

test('draws the sheet over the list as a sentence of tokens, and starts with the keyboard', async ({ browser }) => {
  const { context, page } = await desktop(browser)
  const asked = await acts(page)
  await page.goto('/')
  await expect(page.getByRole('complementary', { name: 'Sessions' })).toBeVisible()
  // c opens it, over the list, which stays where it was beneath.
  await page.keyboard.press('c')
  await expect(sheet(page)).toBeVisible()
  await expect(page).toHaveURL(/#\/start$/)
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))
  const box = await sheet(page).boundingBox()
  expect(Math.round(box?.width ?? 0)).toBe(560)
  expect(Math.round((box?.x ?? 0) + (box?.width ?? 0) / 2)).toBe(640)
  // It reads as a sentence whose words are tinted capsules the person may change.
  await expect(page.locator('.sentence')).toContainText(/^Start .+ in .+ on /)
  const wash = await tint(page, '--accent-tint')
  for (const token of [agentToken(page), picked(page)]) {
    await expect(token).toHaveCSS('border-radius', '999px')
    await expect(token).toHaveCSS('background-color', wash)
  }
  // Beside a list, the first prompt takes the keyboard, and Start ends where the sheet does.
  await expect(firstPrompt(page)).toBeFocused()
  const start = await startButton(page).boundingBox()
  expect(Math.abs((start?.x ?? 0) + (start?.width ?? 0) - ((box?.x ?? 0) + (box?.width ?? 0) - 14))).toBeLessThan(1)
  await expect(sheet(page).locator('.sh-hint')).toContainText(/to start$/)
  // Cmd or Ctrl with Enter starts, from the prompt too, once the sheet may
  // start, as Start does.
  await firstPrompt(page).fill('with the keyboard')
  await expect(startButton(page)).toBeEnabled()
  await firstPrompt(page).press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await expect(page.getByRole('alert')).toContainText('not now')
  expect(asked).toEqual([expect.objectContaining({ verb: 'start', text: 'with the keyboard' })])
  await expect(firstPrompt(page)).toHaveValue('with the keyboard')
  // Escape closes it, and the page is where it was.
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toHaveCount(0)
  await expect(page).toHaveURL(/\/(#\/)?$/)
  await context.close()
})

test('keeps the keyboard on the sheet while it covers the page, and gives it back to what opened it', async ({
  browser,
}) => {
  const { context, page } = await desktop(browser)
  try {
    await page.goto('/')
    const opener = page.getByRole('button', { name: 'Start an agent' }).first()
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(sheet(page)).toBeVisible()
    await expect(firstPrompt(page)).toBeFocused()
    // However far the keyboard goes either way, it never reaches the page beneath.
    const under = () => page.evaluate(() => !!document.querySelector('.d-shell')?.contains(document.activeElement))
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press(key)
        expect(await under()).toBe(false)
      }
    }
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toHaveCount(0)
    await expect(opener).toBeFocused()
  } finally {
    await context.close()
  }
})

test('starts an agent from the page, and opens it', async ({ page }) => {
  const sid = '0e000000-0000-7000-8000-00000000000e'
  const started = startable({ FAKE_SESSION: sid, FAKE_HOOKS: '1', FAKE_TURN_MS: '500' })
  try {
    await paired(page)
    await page.goto('/#/start')
    await expect(page.getByRole('heading', { name: 'Start an agent' })).toBeVisible()
    await picked(page).click()
    await page.getByRole('textbox', { name: 'Directory' }).fill(session(api)?.cwd ?? '')
    await expect(firstPrompt(page)).toHaveAttribute(
      'placeholder',
      /^What should .+ do\? Without a prompt, it waits for yours\.$/,
    )
    await firstPrompt(page).fill('from the start sheet')
    await startButton(page).click()
    await expect(page).toHaveURL(new RegExp(`#/s/${sid}$`), { timeout: 30_000 })
    await expect(sheet(page)).toHaveCount(0)
    // The agent got the first prompt.
    await expect.poll(() => readFileSync(started.out, 'utf8'), { timeout: 15_000 }).toContain('from the start sheet')
    // The session (unit S) shows its answer.
    await expect(page.locator('.md').last()).toHaveText('answered: from the start sheet', { timeout: 15_000 })
  } finally {
    started.stop()
  }
})

test('raises what it started in place of the sheet, which goes the way it came, and goes back where the sheet was opened', async ({
  page,
}) => {
  await paired(page)
  // tmag starts it, and names the session it shows.
  await page.route(
    (url) => url.pathname === '/v2/act',
    (route) =>
      route.fulfill({
        json: {
          schema: 'tmag/v2',
          seq: 1,
          pane: paneOf(api),
          session: { id: api.session, agent: 'claude' },
          dir: session(api)?.cwd,
        },
      }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: 'Start an agent', exact: true }).click()
  await expect(sheet(page)).toBeVisible()
  await expect(startButton(page)).toBeEnabled()
  await settled(page)
  const rising = seen(page, '.p-layer.in-up')
  const going = seen(page, '.ov.out')
  await startButton(page).click()
  // The session rises in place of the page the sheet covered, as the sheet
  // goes down the way it came.
  expect((await rising).names).toContain('page-up-in')
  expect((await going).names).toEqual(expect.arrayContaining(['opacity', 'transform']))
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.locator('.ov')).toHaveCount(0)
  // Back goes where the sheet was opened from, not to the sheet.
  await back(page)
  await expect(page).toHaveURL(inbox)
  await expect(sheet(page)).toHaveCount(0)
})

test('leaves the person where they went while a start they left ends', async ({ page }) => {
  await paired(page)
  const pane = paneOf(docs)
  const go = stalled(page, pane)
  await startIn(page, docs)
  await startButton(page).click()
  await expect(sheet(page).getByRole('button', { name: 'Starting…' })).toBeDisabled()
  await sheet(page).getByRole('button', { name: 'Cancel' }).click()
  await page.goto(`/#/s/${api.session}`)
  go()
  // What became of it shows among the notices (unit M), with the way to its pane (unit K).
  await page.getByRole('link', { name: 'Open its pane' }).click()
  await expect(page.getByRole('heading', { name: 'docs' })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
})

test('leaves the person on the start sheet of another computer while a start they left there ends', async ({
  page,
}) => {
  await paired(page, '', 'two')
  const pane = paneOf(docs)
  const go = stalled(page, pane)
  await startIn(page, docs)
  await expect(computerToken(page)).toHaveAccessibleName('Computer localhost, change it')
  await startButton(page).click()
  await page.goto('/#/two/start')
  await expect(computerToken(page)).toHaveAccessibleName('Computer two, change it')
  go()
  // It ends in the notices (unit M), not on the sheet of another computer.
  await expect(page.getByRole('link', { name: 'Open its pane' })).toBeVisible()
  await expect(sheet(page).getByRole('alert')).toHaveCount(0)
  await expect(page).toHaveURL(/#\/two\/start$/)
})

test('starts on the computer its link names, once that computer says it starts agents', async ({ page }) => {
  // Where its agents may start comes when the test lets it.
  const places = hold()
  await page.route(
    (url) => url.pathname === '/two/v2/dirs' && !url.searchParams.has('dir'),
    async (route) => {
      await places.held
      await route.continue()
    },
  )
  await paired(page, '', 'two')
  await page.goto('/#/two/start')
  await expect(computerToken(page)).toHaveAccessibleName('Computer two, change it')
  await expect(agentToken(page)).toHaveAccessibleName('Agent, not known yet')
  // The computers the page works with are the computer's menu, each with its tmag.
  await computerToken(page).click()
  const computers = page.getByRole('menu', { name: 'Computers' })
  await expect(computers.getByRole('menuitemradio')).toHaveText([/^localhost\s*tmag /, /^two\s*tmag /])
  // The agents it offers, one that resumes among them, turn the sentence's
  // verb into a choice; every other word stays the control it was, the
  // menu open on it included.
  places.go()
  await expect(verbToken(page)).toBeVisible()
  await expect(computerToken(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('menu')).toHaveCount(1)
  await expect(computers.getByRole('menuitemradio')).toHaveText([/^localhost\s*tmag /, /^two\s*tmag /])
  await expect(computers.getByRole('menuitemradio', { name: /^localhost/ })).toBeFocused()
})

test('says when a started agent did not get its prompt, and keeps the prompt for it', async ({ page }) => {
  await paired(page)
  await startFailed(page, 409, { code: 'refused:busy', message: 'it works' })
  await startIn(page, api)
  await firstPrompt(page).fill('never given')
  await startButton(page).click()
  await expect(page.getByRole('alert')).toContainText(
    'It started, but tmag did not give it your prompt, which waits in its message box: it cannot take a prompt while it works',
  )
  await page.getByRole('link', { name: 'Open it' }).click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  // Its message box (unit S) holds the prompt.
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('never given')
})

test('says when it is unknown whether a started agent got its prompt, and keeps no copy in its message', async ({
  page,
}) => {
  await paired(page)
  await startFailed(page, 500, { code: 'error', message: 'delivered but not logged; do not repeat it' })
  await startIn(page, api)
  await firstPrompt(page).fill('maybe given')
  await startButton(page).click()
  await expect(page.getByRole('alert')).toContainText('It started, and whether it got the prompt is unknown')
  await page.getByRole('link', { name: 'Open it' }).click()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  // Its message box (unit S) holds no copy.
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  // The sheet still holds it, for the person to see what it was.
  await page.goBack()
  await expect(firstPrompt(page)).toHaveValue('maybe given')
})

test('chooses where to start from where agents ran and the directories a path completes in', async ({ page }) => {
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
  // Opened from the keyboard, the picker is there whole at once, as a
  // list a field completes is, and takes what is typed next.
  await picked(page).focus()
  expect(await atOnce(page, '.lc-dirs', () => page.keyboard.press('Enter'))).toBe(true)
  await expect(picked(page)).toHaveAttribute('aria-expanded', 'true')
  const box = page.getByRole('textbox', { name: 'Directory' })
  await expect(box).toBeFocused()
  // What it offers first is where agents ran lately.
  await expect(page.locator('.lc-recent')).toContainText(cwd)
  const use = page.getByRole('button', { name: 'Use this directory' })
  await expect(use).toBeEnabled()
  // Up goes above the directory chosen, to the ones beside it.
  await page.getByRole('button', { name: 'Up one level' }).click()
  await expect(box).toHaveValue(`${work}/`)
  const listed = page.locator('.lc-browse .lc-folder-name')
  await expect(listed).toHaveText(['api', 'docs', 'ops', 'web'])
  // The start of a name is no directory, and says nothing of it while it
  // completes; what it completes stays where it is while the computer says
  // what the path is.
  await box.fill(`${work}/d`)
  await expect(listed).toHaveText(['docs'])
  await expect(use).toBeDisabled()
  await settled(page)
  const aimed = await listed.first().boundingBox()
  const said = page.waitForResponse((r) => new URL(r.url()).searchParams.get('dir') === `${work}/d`)
  check.go()
  await said
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await listed.first().boundingBox()).toEqual(aimed)
  await expect(use).toBeDisabled()
  await expect(page.locator('.lc-dirs')).not.toContainText('No directory has this path.')
  await box.fill(`${work}/`)
  await page.locator('.lc-browse').getByRole('button', { name: 'api', exact: true }).click()
  await expect(box).toHaveValue(`${cwd}/`)
  await page.getByRole('button', { name: 'Up one level' }).click()
  await expect(box).toHaveValue(`${work}/`)
  // Enter uses the directory typed and starts nothing; the person is back on the sentence's directory.
  await box.fill(cwd)
  await box.press('Enter')
  await expect(picked(page)).toContainText('api')
  await expect(picked(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(picked(page)).toBeFocused()
  await expect(sheet(page)).toBeVisible()
  // Escape closes the picker, at once, and not the sheet.
  await picked(page).press('Enter')
  await expect(box).toBeFocused()
  expect(await atOnce(page, '.lc-dirs', () => box.press('Escape'))).toBe(true)
  await expect(box).toHaveCount(0)
  await expect(picked(page)).toBeFocused()
  await expect(sheet(page)).toBeVisible()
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
  await expect(picked(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(picked(page)).toHaveAttribute('aria-label', `Directory ${work}/web, change it`)
  // A directory tmag lists only part of may hold what it does not list.
  await page.route(
    (url) => url.pathname === '/v2/dirs' && url.searchParams.get('dir') === '/big',
    (route) =>
      route.fulfill({ json: { schema: 'tmag/v2', dir: { path: '/big', parent: '/', dirs: [], truncated: true } } }),
  )
  await picked(page).click()
  await box.fill('/big/x')
  await expect(page.locator('.lc-none')).toContainText('it lists only part of a directory this large')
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
  await expect(page.locator('.lc-browse .lc-note.is-failed')).toHaveText('open /locked: permission denied')
  await expect(use).toBeDisabled()
  // A path that names no directory starts nothing, and says so once.
  await box.fill(`${work}/nowhere`)
  await expect(page.locator('.lc-dirs')).toContainText('No directory has this path.')
  await expect(listed).toHaveCount(0)
  await expect(page.locator('.lc-none')).toHaveCount(0)
  await expect(use).toBeDisabled()
  await startButton(page).click()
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
  const rows = page.locator('.lc-recent .lc-place')
  await expect(rows.locator('.lc-place-name')).toHaveText(['api', 'api', 'api', 'notes'])
  // A worktree is named by its branch, as its project's other places are.
  await expect(rows.nth(0).locator('.lc-branch')).toHaveText('main')
  await expect(rows.nth(1).locator('.lc-branch')).toHaveText('feat/search')
  // Of places that name alike, each shows what tells it from the others; a
  // long path, whole, keeps its end in sight and runs past no edge.
  await expect(rows.locator('.lc-place-path')).toHaveText([
    '…/src/api',
    '…/search',
    '…/archive/api',
    long.replace('/home/me', '~'),
  ])
  const sideways = () =>
    page.evaluate(() => {
      const scroll = document.querySelector('.launch .sh-body') as HTMLElement
      const root = document.documentElement
      return (
        scroll.scrollWidth > scroll.clientWidth ||
        root.scrollWidth > root.clientWidth ||
        scroll.getBoundingClientRect().right > root.clientWidth
      )
    })
  expect(await sideways()).toBe(false)
  // A place picked is the one used, and says its branch where it is offered a worktree.
  await rows.nth(1).click()
  await expect(picked(page)).toHaveAttribute('aria-label', `Directory ${tree}, change it`)
  await expect(page.getByRole('radio', { name: 'This directory' })).toHaveAccessibleDescription(
    '~/src/api/.worktrees/search · feat/search',
  )
  expect(await sideways()).toBe(false)
  // A path longer than the sentence keeps its end in sight in its token.
  await picked(page).click()
  await rows.nth(3).click()
  const token = await picked(page).boundingBox()
  const body = await page.locator('.launch .sh-body').boundingBox()
  expect((token?.x ?? 0) + (token?.width ?? 0)).toBeLessThanOrEqual((body?.x ?? 0) + (body?.width ?? 0))
  expect(await sideways()).toBe(false)
})

test('keeps directory selection stable and picker lists within their width', async ({ page }, info) => {
  await paired(page)
  const short = '/home/me/app'
  const long = `/home/me/${'long-project-name-'.repeat(8)}/notes`
  await placesAs(page, (places) => ({
    ...places,
    home: '/home/me',
    recent: [{ dir: short }, { dir: long }],
  }))
  await page.route(
    (url) => url.pathname === '/v2/dirs' && url.searchParams.has('dir'),
    (route) =>
      route.fulfill({
        json: {
          schema: 'tmag/v2',
          dir: {
            path: new URL(route.request().url()).searchParams.get('dir'),
            dirs: [{ name: 'long-folder-name-'.repeat(12), repo: true }],
          },
        },
      }),
  )
  await page.goto('/#/start')
  await settled(page)
  for (const width of [320, 393, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const geometry = []
    for (const dir of [short, long, short]) {
      if (!(await page.locator('.lc-dirs').count())) await picked(page).click()
      await page
        .locator('.lc-place')
        .filter({ hasText: dir.replace('/home/me', '~') })
        .click()
      await expect(picked(page)).toHaveAttribute('aria-label', `Directory ${dir}, change it`)
      await settled(page)
      geometry.push(
        await page.locator('.sentence').evaluate((e) => {
          const box = e.getBoundingClientRect()
          const dir = e.querySelector('.lc-dir')?.getBoundingClientRect()
          return { height: box.height, top: (dir?.top ?? 0) - box.top, width: dir?.width }
        }),
      )
    }
    expect(geometry[1]).toEqual(geometry[0])
    expect(geometry[2]).toEqual(geometry[0])
    await picked(page).click()
    await page.getByRole('textbox', { name: 'Directory', exact: true }).fill('/home/me/')
    await expect(page.locator('.lc-folder')).toHaveCount(1)
    await expect(page.locator('.lc-browse .lc-list')).toHaveAttribute('aria-busy', 'false')
    const tag = await page.locator('.lc-folder .tag').boundingBox()
    expect(tag).not.toBeNull()
    expect(tag?.height).toBeLessThan(20)
    const overflow = await page
      .locator('.lc-dirs, .lc-dirs ul, .launch .sh-body')
      .evaluateAll((els) => els.map((e) => ({ class: e.className, overflow: e.scrollWidth - e.clientWidth })))
    expect(
      overflow.every((e) => e.overflow <= 1),
      JSON.stringify(overflow),
    ).toBe(true)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ caret: 'initial', path: info.outputPath(`picker-${width}-${colorScheme}.png`) })
    }
    await page.getByRole('textbox', { name: 'Directory', exact: true }).press('Escape')
  }
})

test('offers the agents the computer has and its templates, and starts none it lacks', async ({ page }) => {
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
        { name: 'review', agent: 'claude', resume: false },
        { name: 'gone', agent: 'omp', resume: false, missing: true },
      ],
    }),
    places.held,
  )
  await startIn(page, docs)
  // Until the computer says which agents it has, it names none, and starts none.
  const start = startButton(page)
  await expect(agentToken(page)).toHaveAccessibleName('Agent, not known yet')
  await expect(agentToken(page)).toBeDisabled()
  await expect(start).toBeDisabled()
  places.go()
  await expect(agentToken(page)).toHaveAccessibleName('Agent Pi, change it')
  await expect(start).toBeEnabled()
  // Its menu checks the one the sentence names.
  await agentToken(page).click()
  await expect(page.getByRole('menuitemradio')).toHaveText(['Claude Code', 'Pi', /^review\s*Claude Code$/, /^gone/])
  await expect(page.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName('Pi')
  await expect(page.getByRole('menuitemradio', { name: 'review Claude Code' })).toBeEnabled()
  // A template whose program the computer lacks shows, says which, and cannot be chosen.
  const gone = page.getByRole('menuitemradio', { name: /^gone/ })
  await expect(gone).toBeDisabled()
  await expect(gone).toContainText('needs oh-my-pi')
  await dismiss(page)
  await expect(verbToken(page)).toHaveCount(0)
  // On a phone, Cancel and Start share the sheet's foot, Start at its right.
  const foot = await page.locator('.launch .sh-foot').boundingBox()
  const at = await start.boundingBox()
  const cancel = await sheet(page).getByRole('button', { name: 'Cancel' }).boundingBox()
  expect((foot?.x ?? 0) + (foot?.width ?? 0) - ((at?.x ?? 0) + (at?.width ?? 0))).toBeLessThan(20)
  expect(cancel?.y).toBe(at?.y)
  // A computer that has none of them says so, and starts only a template.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await placesAs(page, (places) => ({
    ...places,
    agents: [],
    templates: [{ name: 'review', agent: 'claude', resume: false }],
  }))
  await page.reload()
  await expect(sheet(page).locator('.lc-lacks')).toHaveText(
    'None of Claude Code, Codex, Pi, oh-my-pi or Antigravity CLI is on the PATH tmag runs with on localhost.',
  )
  await expect(agentToken(page)).toHaveAccessibleName('Agent, choose one')
  await agentToken(page).click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(1)
  await dismiss(page)
  await expect(start).toBeDisabled()
  await agentPick(page, 'review Claude Code')
  await expect(agentToken(page)).toHaveAccessibleName('Agent review, change it')
  await expect(start).toBeEnabled()
})

test('offers to resume through a template that resumes, though the computer lacks its agent by name', async ({
  page,
}) => {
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
  await agentPick(page, 'special Pi')
  await expect(verbToken(page)).toBeVisible()
  await agentPick(page, 'plain Claude Code')
  await expect(verbToken(page)).toHaveCount(0)
})

test("says in tmag's words why a start left no agent running", async ({ page }) => {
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
  await agentPick(page, 'oh-my-pi')
  const start = startButton(page)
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
})

test('resumes a conversation of an agent on its own screen, where the person picks it', async ({ page }) => {
  await paired(page)
  const cwd = session(docs)?.cwd ?? ''
  const pane = paneOf(docs)
  await placesAs(page, (places) => ({
    ...places,
    agents: ['claude', 'codex', 'pi'].map((name) => ({ name, resume: true })),
    templates: [{ name: 'review', agent: 'claude', resume: true }],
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
  await firstPrompt(page).fill('for a new conversation')
  // What the person must mend takes them to it, and leaves once they do.
  const worktree = page.getByRole('radio', { name: 'New worktree' })
  const branch = page.getByRole('textbox', { name: 'Branch' })
  await opt(page, 'New worktree')
  await startButton(page).click()
  await expect(page.getByRole('alert')).toHaveText('Name the branch its worktree is for.')
  await expect(branch).toBeFocused()
  await branch.fill('feat/resume')
  await expect(page.getByRole('alert')).toHaveCount(0)
  // A template resumes as its agent does.
  await expect(verbToken(page)).toBeVisible()
  await agentPick(page, 'review Claude Code')
  await expect(verbToken(page)).toBeVisible()
  // Asked for, it takes no prompt and no worktree, and says why in their
  // place at once.
  expect(await atOnce(page, '.lc-form .fld-note', () => verbPick(page, 'Resume'))).toBe(true)
  await expect(verbToken(page)).toHaveAccessibleName('Resume a conversation it had, change it')
  await expect(page.getByRole('heading', { name: 'Resume an agent' })).toBeVisible()
  await expect(firstPrompt(page)).toHaveCount(0)
  await expect(worktree).toHaveCount(0)
  await expect(branch).toHaveCount(0)
  await expect(sheet(page).locator('.fld-note')).toHaveText(
    'Claude Code lists its conversations on its screen, which opens next: pick one there. A resume takes no first prompt or worktree.',
  )
  await startButton(page, 'Resume').click()
  await expect(page.getByRole('alert')).toHaveText('Not started: claude is not on the PATH tmag runs with')
  expect(asked[0]).toEqual({ verb: 'start', template: 'review', dir: cwd, resume: true })
  // Back to Start, at once, what the person wrote is all there still.
  expect(await atOnce(page, '.lc-form textarea', () => verbPick(page, 'Start'))).toBe(true)
  await expect(firstPrompt(page)).toHaveValue('for a new conversation')
  await expect(branch).toHaveValue('feat/resume')
  await verbPick(page, 'Resume')
  await agentPick(page, 'Pi')
  await startButton(page, 'Resume').click()
  // Its pane's screen opens.
  await expect.poll(() => decodeURIComponent(new URL(page.url()).hash)).toBe(`#/p/${pane.server}:${pane.id}`)
  expect(asked[1]).toEqual({ verb: 'start', agent: 'pi', dir: cwd, resume: true })
  // The prompt stays for the next agent the person starts.
  await startIn(page, docs)
  await expect(firstPrompt(page)).toHaveValue('for a new conversation')
  // The pane's screen (unit K) has keys to pick a conversation there.
  await page.goBack()
  await expect(page.getByRole('heading', { name: basename(cwd) })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Escape' })).toBeVisible()
})

test('opens resuming from a link that resumes, which the person may turn back to a start', async ({ page }) => {
  await paired(page)
  const cwd = session(docs)?.cwd ?? ''
  await placesAs(page, (places) => ({ ...places, agents: [{ name: 'pi', resume: true }] }))
  const asked = await acts(page)
  await page.goto(`/#/start/${encodeURIComponent(cwd)}/resume`)
  await expect(page.getByRole('heading', { name: 'Resume an agent' })).toBeVisible()
  await expect(page.locator('.sentence')).toContainText(/^Resume Pi in /)
  await startButton(page, 'Resume').click()
  await expect(page.getByRole('alert')).toContainText('not now')
  expect(asked).toEqual([{ verb: 'start', agent: 'pi', dir: cwd, resume: true }])
  await verbPick(page, 'Start')
  await expect(page.getByRole('heading', { name: 'Start an agent' })).toBeVisible()
  await expect(firstPrompt(page)).toBeVisible()
  // Where the agent resumes not, a link that resumes starts.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await placesAs(page, (places) => ({ ...places, agents: [{ name: 'pi', resume: false }] }))
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Start an agent' })).toBeVisible()
  await expect(verbToken(page)).toHaveCount(0)
})

test('says where to pick the conversation of a resume the person left', async ({ page }) => {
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
  await verbPick(page, 'Resume')
  await startButton(page, 'Resume').click()
  await sheet(page).getByRole('button', { name: 'Close' }).click()
  await page.goto(`/#/s/${api.session}`)
  opened.go()
  // What became of it shows among the notices (unit M), with the way to its pane (unit K).
  await expect(notices(page).getByText('its conversations show on its screen, for you to pick one.')).toBeVisible()
  await page.getByRole('link', { name: 'Open its pane' }).click()
  await expect(page.getByRole('heading', { name: basename(cwd) })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
})

test("opens an agent's own picker of conversations, where the person picks one with keys", async ({ page }) => {
  const sid = '0f100000-0000-7000-8000-0000000000f1'
  const started = startable({ FAKE_SESSION: sid, FAKE_HOOKS: '1', FAKE_KEYS: '1' })
  let picker = ''
  try {
    await paired(page)
    await startIn(page, docs)
    // The verb turns once the computer says its agents resume.
    await expect(verbToken(page)).toBeVisible()
    await agentPick(page, 'Pi')
    await verbPick(page, 'Resume')
    await startButton(page, 'Resume').click()
    // Its pane's screen (unit K) opens on the agent's picker, which takes the person's keys.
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

test('starts in a worktree of its own where an agent already runs, unless the person runs it beside', async ({
  page,
}) => {
  await paired(page)
  const asked = await acts(page)
  // Outside a repository, it says the two will edit the same files, and offers no worktree.
  await startIn(page, api)
  const callout = sheet(page).locator('.lc-beside')
  await expect(callout).toHaveText('Claude Code runs in this directory: both will edit the same files.')
  await expect(page.getByRole('radio')).toHaveCount(0)
  await repository(api, async (dir) => {
    await page.reload()
    // In a repository whose work tree it runs in, a worktree of its own is chosen.
    const tree = page.getByRole('radio', { name: 'New worktree' })
    const beside = page.getByRole('radio', { name: 'Run beside it' })
    await expect(tree).toBeChecked()
    await expect(callout).toHaveText(
      'Claude Code runs in this work tree. A worktree of its own keeps the two from editing the same files.',
    )
    await expect(page.getByRole('textbox', { name: 'Branch' })).toHaveAttribute(
      'placeholder',
      'A branch of api, new or not',
    )
    await page.getByRole('textbox', { name: 'Branch' }).fill('feat/beside')
    await startButton(page).click()
    await expect(page.getByRole('alert')).toContainText('not now')
    expect(asked.at(-1)).toEqual({ verb: 'start', agent: 'claude', dir, worktree: 'feat/beside' })
    // Beside it, it starts in the directory, and says what that means.
    await opt(page, 'Run beside it')
    await expect(callout).toHaveText('Claude Code runs in this work tree: both will edit the same files.')
    await expect(page.getByRole('textbox', { name: 'Branch' })).toHaveCount(0)
    await startButton(page).click()
    expect(asked.at(-1)).toEqual({ verb: 'start', agent: 'claude', dir })
    // What the person chose stays where they choose another directory.
    await picked(page).click()
    await page.getByRole('textbox', { name: 'Directory' }).fill(session(docs)?.cwd ?? '')
    await page.getByRole('button', { name: 'Use this directory' }).click()
    await expect(page.getByRole('radio')).toHaveCount(0)
    // Back in the repository, the choice is there again at once, as what
    // follows the directory is.
    await picked(page).click()
    const path = page.getByRole('textbox', { name: 'Directory' })
    expect(await atOnce(page, '.choice', () => path.fill(dir))).toBe(true)
    await page.getByRole('button', { name: 'Use this directory' }).click()
    await expect(beside).toBeChecked()
  })
})

test('unfolds the branch of a worktree as it is chosen and folds it away, and tells again, at its field, what is still to mend', async ({
  page,
}) => {
  await paired(page)
  await repository(api, async () => {
    await startIn(page, api)
    const branch = page.getByRole('textbox', { name: 'Branch' })
    await expect(page.getByRole('radio', { name: 'New worktree' })).toBeChecked()
    await expect(branch).toBeVisible()
    await settled(page)
    const fold = page.locator('.choice .fold')
    const full = await fold.evaluate((e) => e.getBoundingClientRect().height)
    // Beside it, the branch folds away from its height to none, and what is
    // under it moves up with it.
    const closing = seen(page, '.choice .fold.out')
    await opt(page, 'Run beside it')
    const shut = await closing
    expect(shut.names).toContain('grid-template-rows')
    expect(shut.height).toBeLessThan(full)
    await expect(branch).toHaveCount(0)
    // In a worktree again, it unfolds from none.
    const opening = seen(page, '.choice .fold')
    await opt(page, 'New worktree')
    const grown = await opening
    expect(grown.names).toContain('grid-template-rows')
    expect(grown.height).toBeLessThan(full)
    await expect(branch).toBeVisible()
    // What is still to mend shows over the foot at once, and marks its field.
    expect(await atOnce(page, '.lc-told', () => startButton(page).click())).toBe(true)
    const alert = sheet(page).getByRole('alert')
    await expect(alert).toHaveText('Name the branch its worktree is for.')
    await expect(branch).toHaveAttribute('aria-invalid', 'true')
    await expect(branch).toBeFocused()
    // Told again, the same words are an alert of their own, which moves no
    // more than the first.
    await alert.evaluate((e) => {
      e.dataset.before = ''
    })
    const again = seen(page, '.lc-told:not([data-before])')
    await startButton(page).click()
    expect((await again).names).toEqual([])
    await expect(alert).toHaveText('Name the branch its worktree is for.')
    // Mending it takes the mark and the words away, at once.
    expect(await atOnce(page, '.lc-told', () => branch.fill('feat/fold'))).toBe(true)
    await expect(branch).not.toHaveAttribute('aria-invalid')
    await expect(alert).toHaveCount(0)
  })
})

test('starts nothing on another computer than the one a link names', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/lab/start/${encodeURIComponent(session(api)?.cwd ?? '')}`)
  await expect(sheet(page)).toBeVisible()
  await expect(startButton(page)).toHaveCount(0)
  // What a link to a computer the page does not work with says is unit M's.
  await expect(sheet(page)).toContainText('This page does not work with a computer named lab.')
  await expect(sheet(page).getByRole('button', { name: 'Add it' })).toBeVisible()
})

test('starts in the very directory its link names', async ({ page }) => {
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
    await firstPrompt(page).fill('in the one with a space')
    await startButton(page).click()
    await expect(page.getByRole('alert')).toBeVisible()
    expect(asked).toBe(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('keeps the directory it showed once the person acts on it, though the places come later', async ({ page }) => {
  await paired(page)
  // The person writes a prompt for it, or says to use it.
  for (const act of [
    () => firstPrompt(page).fill('for the directory it showed'),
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
              templates: [{ name: 'later', agent: 'claude', resume: false }],
              agents: [{ name: 'claude', resume: false }],
            },
          },
        })
      },
    )
    await page.goto('/#/start')
    await page.reload()
    // Until the computer says where its agents ran, it starts nothing.
    await expect(startButton(page)).toBeDisabled()
    await expect(picked(page)).toBeVisible()
    const shown = (await picked(page).getAttribute('aria-label')) ?? ''
    await act()
    release()
    // The places came: the template they name shows.
    await agentToken(page).click()
    await expect(page.getByRole('menuitemradio', { name: 'later Claude Code' })).toBeVisible()
    await dismiss(page)
    await expect(startButton(page)).toBeEnabled()
    await expect(picked(page)).toHaveAttribute('aria-label', shown)
    expect(shown).not.toContain('/elsewhere')
  }
})

test('keeps the computer it first showed, though another answers later', async ({ page }) => {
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
  await expect(computerToken(page)).toHaveAccessibleName('Computer two, change it')
  await picked(page).click()
  await page.getByRole('textbox', { name: 'Directory' }).fill(session(ops)?.cwd ?? '')
  release()
  await computerToken(page).click()
  await expect(page.getByRole('menuitemradio', { name: /^localhost\b/ })).toBeVisible()
  await dismiss(page)
  await expect(computerToken(page)).toHaveAccessibleName('Computer two, change it')
  await startButton(page).click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(asked).toEqual([{ path: '/two/v2/act', dir: session(ops)?.cwd ?? '' }])
  // Turned to another computer, it starts from that one's own defaults.
  await computerPick(page, 'localhost')
  await expect(computerToken(page)).toHaveAccessibleName('Computer localhost, change it')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('shows at the address it keeps what a link showed at another address of the same computer', async ({ page }) => {
  await pairedTwice(page)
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
  await page.goto(`/#/again/s/${api.session}`)
  // The session's message box is unit S's.
  await page.getByRole('textbox', { name: 'Message' }).fill('written at the other address')
  // The first address says which computer it is: the same one; the notices (unit M) say so.
  release()
  await expect(page.getByRole('alert')).toContainText('That is localhost, which the page already works with.')
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('written at the other address')
})

test('starts nothing once the computers change under the sheet, until the person starts over', async ({ page }) => {
  await pairedTwice(page)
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
  const dir = encodeURIComponent(session(api)?.cwd ?? '')
  await page.goto(`/#/again/start/${dir}`)
  await firstPrompt(page).fill('for the computer it showed')
  // The first address says which computer it is: the one at again.
  release()
  await expect(sheet(page)).toContainText('The computers changed while this sheet was open')
  await expect(page).toHaveURL(new RegExp(`#/start/${dir}$`))
  await expect(startButton(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Start over' }).click()
  await expect(picked(page)).toHaveAttribute('aria-label', `Directory ${session(api)?.cwd ?? ''}, change it`)
  await expect(firstPrompt(page)).toHaveValue('for the computer it showed')
})
