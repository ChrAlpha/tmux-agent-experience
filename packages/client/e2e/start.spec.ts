import { mkdirSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { expect } from '@playwright/test'
import type { Startable } from '../src/contract'
import {
  api,
  back,
  choose,
  desktop,
  docs,
  edgesOf,
  hold,
  keylinesOf,
  onLine,
  ops,
  paired,
  picked,
  placesAs,
  ringOf,
  settled,
  stalled,
  startFailed,
  startIn,
  tap,
  test,
  tint,
  washOf,
} from './helpers'
import { pairingCode, paneOf, person, serves, session, startable, tmux } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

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
