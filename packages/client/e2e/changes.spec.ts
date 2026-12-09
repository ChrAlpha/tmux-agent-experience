import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, type Locator, type Page } from '@playwright/test'
import { api, desktop, idle, paired, repository, seen, test, tint } from './helpers'
import { compares, person, said, serves } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

/** An agent's session with its Changes lens showing. */
const changes = (page: Page) => page.goto(`/#/s/${api.session}/changes`)

/** One of a session's lenses, as its stage names them. */
const lens = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })

/** A file's row on a phone's list of files, by its name. */
const row = (page: Page, name: string) =>
  page.locator('.frow', { has: page.locator('.ch-name').getByText(name, { exact: true }) })

/** A line of a patch that shows, by its code. */
const line = (page: Page, code: string) => page.locator('.dl', { has: page.locator('.dc', { hasText: code }) })

/** The control that begins a comment on a line of a patch, by its code. */
const begin = (page: Page, code: string) => line(page, code).locator('button.ln-g')

/** The names of the files a phone's list shows, in its order. */
const listed = (page: Page) => page.locator('.frow .ch-name')

test("shows what an agent's directory changed, and sends what the person says of a line in its review", async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    await paired(page)
    await changes(page)
    const file = row(page, 'parse.go')
    await expect(file).toContainText('+2')
    await expect(file).not.toContainText('−')
    await file.click()
    await expect(page.locator('.fs-name')).toHaveText('parse.go1/1')
    // On a phone, the whole line begins a comment on it.
    await line(page, 'func Parse() {}').click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('name it Read')
    // The agent changes the file while the comment is written: the comment
    // stays with its line, and is sent as the file numbers that line now.
    writeFileSync(join(dir, 'parse.go'), 'package parse\n\n// Parse parses.\nfunc Parse() {}\n')
    person(`tmag send ${api.session} 'look again'`)
    await expect(line(page, '// Parse parses.')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveValue('name it Read')
    await page.getByRole('button', { name: 'Add to review' }).click()
    const note = page.locator('.cnote')
    await expect(note.locator('.cn-t')).toHaveText('name it Read')
    await expect(note.locator('xpath=preceding-sibling::div[contains(@class, "dl")][1]').locator('.dc')).toHaveText(
      'func Parse() {}',
    )
    // The review waits over the composer, and goes with what it holds.
    await idle(api)
    await page.getByRole('button', { name: 'Send review' }).click()
    await expect.poll(() => said(api).join('\n')).toContain('parse.go:4: name it Read\n> func Parse() {}')
    await expect(note).toHaveCount(0)
  })
})

test('runs changes wider than prose beside the list, and a patch across the column of a phone', async ({
  page,
  browser,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async () => {
    const d = await desktop(browser)
    await changes(d.page)
    await expect(d.page.locator('.dfile-h', { hasText: 'parse.go' })).toBeVisible()
    // Beside the list, the changes take a column of 1000 px at most, past
    // the 680 the turns read in, as far as the stage has room.
    const [column, pane] = await Promise.all(
      [d.page.locator('.changes'), d.page.locator('.lens-pane')].map((l) => l.boundingBox()),
    )
    expect(column?.width).toBeGreaterThan(680)
    expect(column?.width).toBeLessThanOrEqual(1000)
    expect(
      Math.abs((column?.x ?? 0) + (column?.width ?? 0) / 2 - ((pane?.x ?? 0) + (pane?.width ?? 0) / 2)),
    ).toBeLessThan(8)
    await d.context.close()
    // On a phone, a patch runs across the page's column.
    await paired(page)
    await changes(page)
    await row(page, 'parse.go').click()
    // Where it rests, once it came in from the side.
    await expect(page.locator('.fs-name')).toContainText('parse.go')
    await page
      .locator('.ch-phone')
      .evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)).then(() => undefined))
    const [patch, body] = await Promise.all(
      [page.locator('.diff'), page.locator('.p-body')].map((l) => l.boundingBox()),
    )
    const gutter = await page.locator('.p-body').evaluate((e) => Number.parseFloat(getComputedStyle(e).paddingLeft))
    expect(patch?.x).toBe((body?.x ?? 0) + gutter)
    expect(patch?.width).toBe((body?.width ?? 0) - 2 * gutter)
  })
})

test('keeps the comment being written across a reload, and while its file goes back to HEAD', async ({ page }) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    await paired(page)
    await changes(page)
    await row(page, 'parse.go').click()
    await begin(page, 'func Parse() {}').click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('kept while it goes')
    // One comment at a time: no other line begins one meanwhile.
    await expect(page.locator('button.ln-g')).toHaveCount(0)
    await page.reload()
    // The file of the comment being written opens with it.
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveValue('kept while it goes')
    await expect(page.locator('.fs-name')).toContainText('parse.go')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n')
    person(`tmag send ${api.session} 'look again'`)
    await expect(page.locator('.ch-empty-t')).toHaveText(
      compares() ? 'Nothing changed since main' : 'Nothing changed against HEAD',
    )
    await expect(page.locator('.changes .ch-moved')).toContainText('Writing on parse.go:3')
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveValue('kept while it goes')
    await page.getByRole('button', { name: 'Add to review' }).click()
    await expect(page.locator('.ch-review')).toContainText('1 comment in review')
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
    await changes(page)
    await row(page, 'parse.go').click()
    await expect(page.locator('.dl-a button.ln-g')).toHaveCount(2)
    failing = true
    await lens(page, 'Turns').click()
    await lens(page, 'Changes').click()
    await expect(page.locator('.changes > .is-stale')).toContainText('Not read again: not now')
    await row(page, 'parse.go').click()
    await expect(page.locator('.ch-patch > .is-stale')).toContainText('Not read again: not now')
    await expect(page.locator('button.ln-g')).toHaveCount(0)
    failing = false
    await page.locator('.ch-patch > .is-stale').getByRole('button', { name: 'Read again' }).click()
    await expect(page.locator('.dl-a button.ln-g')).toHaveCount(2)
  })
})

test('shows what a branch changed since main and its commits, which unfold and fold back, and comments on lines it committed', async ({
  page,
}) => {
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
    await changes(page)
    const token = page.locator('.ch-base')
    await expect(token).toHaveText('since main')
    // The commits unfold out of their button, its chevron turned, and fold
    // back into it.
    const made = page.getByRole('button', { name: '1 commit' })
    const opening = seen(page, '.fold:has(.commits)')
    await made.click()
    expect((await opening).names).toContain('fold-open')
    await expect(made).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(() => made.locator('svg.i-chev-d').evaluate((e) => getComputedStyle(e).rotate)).toBe('180deg')
    await expect(page.locator('.commits .c-msg')).toHaveText(['feat: lex, without Old'])
    await expect(page.locator('.commits .sha')).toHaveText([/^[0-9a-f]{7}$/])
    await expect(page.locator('.commits .c-at')).toHaveText([/^(now|\d+m)$/])
    const closing = seen(page, '.fold.out:has(.commits)')
    await made.click()
    expect((await closing).names).toContain('fold-close')
    await expect(page.locator('.commits')).toHaveCount(0)
    // What HEAD committed, and what it has not; how each changed, in words too.
    await expect(listed(page)).toHaveText(['lex.go', 'old.go', 'parse.go'])
    const lex = row(page, 'lex.go')
    await expect(lex.locator('.ch-l')).toHaveText('A')
    await expect(lex).toHaveAccessibleName('new lex.go +3')
    await expect(lex.locator('.ch-tag')).toHaveCount(0)
    await expect(row(page, 'parse.go').locator('.ch-tag')).toHaveText('uncommitted')

    // A patch is read since the very commit the list compared with.
    const read = page.waitForRequest((r) => new URL(r.url()).searchParams.get('file') === 'lex.go')
    await lex.click()
    expect(new URL((await read).url()).searchParams.get('base')).toMatch(/^[0-9a-f]{40}$/)
    await begin(page, 'func Lex() {}').click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('export it?')
    await page.getByRole('button', { name: 'Add to review' }).click()
    await page.getByRole('button', { name: 'Next file' }).click()
    await expect(page.locator('.fs-name')).toHaveText('old.go2/3')
    await begin(page, 'func Old() {}').click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('why drop it?')
    await page.getByRole('button', { name: 'Add to review' }).click()

    // Only what is not committed: what was said of the files it no longer
    // lists stays in sight, and a removed line names the base it counts from.
    await page.getByRole('button', { name: '3 files' }).click()
    await token.click()
    await page.getByRole('button', { name: 'Uncommitted only' }).click()
    await expect(token).toHaveText('Uncommitted')
    await expect(listed(page)).toHaveText(['parse.go'])
    await expect(page.locator('.changes .ch-moved .ch-said')).toHaveText([
      'lex.go:3 func Lex() {} export it?',
      'old.go:3 func Old() {} why drop it?',
    ])
    await idle(api)
    await page.getByRole('button', { name: 'Send review' }).click()
    await expect
      .poll(() => said(api).join('\n'))
      .toContain('lex.go:3: export it?\n> func Lex() {}\nold.go:3 (removed since main): why drop it?\n> func Old() {}')
    await expect(page.locator('.ch-moved')).toHaveCount(0)

    // A base that names no commit changes nothing of what shows; the form
    // says why, the ref selected, to be named again.
    await token.click()
    const base = page.getByRole('textbox', { name: 'Base' })
    await base.fill('nope')
    await page.getByRole('button', { name: 'Compare', exact: true }).click()
    const refused = page.locator('.ch-base-form [role="alert"]')
    await expect(refused).toContainText('Not compared with nope: "nope" names no commit')
    await expect(refused).not.toContainText('no base:')
    await expect(base).toBeFocused()
    expect(await base.evaluate((e: HTMLInputElement) => [e.selectionStart, e.selectionEnd])).toEqual([0, 4])
    await expect(token).toHaveText('Uncommitted')
    await expect(listed(page)).toHaveText(['parse.go'])
    await base.fill('main')
    await page.getByRole('button', { name: 'Compare', exact: true }).click()
    await expect(listed(page)).toHaveText(['lex.go', 'old.go', 'parse.go'])
    // The form closes, and the keyboard is back where the base was asked for.
    await expect(base).toHaveCount(0)
    await expect(token).toBeFocused()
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
    await changes(page)
    await expect(page.getByRole('button', { name: '1 commit' })).toBeVisible()
    // HEAD goes back past main's last commit, and no agent reports it: the
    // patch compares with another commit than the list, and shows no line
    // while the list cannot be read again.
    git('reset', '-q', '--soft', 'HEAD~2')
    failing = true
    await row(page, 'old.go').click()
    await expect(page.locator('.ch-patch .ch-why')).toHaveText(
      'Its base moved since the list was read: reading what changed again…',
    )
    await expect(page.locator('.changes > .is-stale')).toContainText('Not read again: not now')
    await expect(page.locator('.diff')).toHaveCount(0)
    failing = false
    await page.locator('.changes > .is-stale').getByRole('button', { name: 'Read again' }).click()
    await expect(page.locator('.pdiff-path .ch-l')).toHaveText('A')
    await expect(line(page, 'package parse')).toHaveClass(/dl-a/)
    await expect(page.locator('.dl-d')).toHaveCount(0)
    await page.locator('.fs-back').click()
    await expect(page.getByRole('button', { name: /commit/ })).toHaveCount(0)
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
    await changes(page)
    await row(page, 'parse.go').click()
    await expect(page.locator('.ch-patch .ch-why')).toHaveText(
      'tmag on this computer does not say what this patch compares with: update it to see its lines.',
    )
    await expect(page.locator('.diff')).toHaveCount(0)
  })
})

test('compares with master in a repository that has no main', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(
    api,
    async () => {
      await paired(page)
      await changes(page)
      await expect(page.locator('.ch-base')).toHaveText('since master')
      await expect(row(page, 'parse.go').locator('.ch-l')).toHaveText('M')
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
    await changes(page)
    await expect(row(page, 'parse.go').locator('.ch-l')).toHaveText('M')
    await expect(page.locator('.ch-base')).toHaveCount(0)
    await expect(page.locator('.ch-against')).toHaveText('Uncommitted')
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
    await changes(page)
    await expect(page.locator('.ch-empty-t')).toHaveText('Not read')
    await expect(page.locator('.ch-empty-s')).toHaveText('Not now.')
    failing = false
    await page.getByRole('button', { name: 'Read again' }).click()
    await expect(row(page, 'parse.go')).toBeVisible()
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
    await changes(page)
    // The home a path is written from comes with the directories, which
    // tmag lists after 0.8.0; without it, the path is whole.
    await expect(page.locator('.ch-top')).toHaveText(serves('dirs') ? '~/work/api' : realpathSync(dir))
    const main = row(page, 'main.go')
    await expect(main.locator('.ch-dir')).toHaveText('cmd/parse/')
    await row(page, 'parse.go').click()
    const patch = page.locator('.diff')
    await expect(patch.locator('.dh')).toHaveText(['@@ -1 +1,4 @@'])
    await expect(patch).not.toContainText('diff --git')
    await expect(patch).not.toContainText('+++')
    await expect(patch.locator('.dl:not(.dl-h) .ln')).toHaveText(['1', '2', '3', '4'])
    await expect(patch.locator('.dl-a')).toHaveCount(3)
    await page.getByRole('button', { name: '2 files' }).click()
    await expect(patch).toHaveCount(0)
    await expect(row(page, 'parse.go')).toBeFocused()
  })
})

test('offers another base where nothing changed since its base, from the base it names', async ({ page }) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  await repository(api, async (_dir, git) => {
    git('commit', '-q', '-a', '-m', 'feat: parse')
    await paired(page)
    await changes(page)
    await expect(page.locator('.ch-empty-t')).toHaveText('Nothing changed since main')
    const token = page.locator('.ch-base')
    await token.click()
    await expect(token).toHaveAttribute('aria-expanded', 'true')
    const base = page.getByRole('textbox', { name: 'Base' })
    await expect(base).toBeFocused()
    await base.fill('HEAD~1')
    await page.getByRole('button', { name: 'Compare', exact: true }).click()
    await expect(token).toHaveText('since HEAD~1')
    await expect(page.getByRole('button', { name: '1 commit' })).toBeVisible()
    await expect(listed(page)).toHaveText(['parse.go'])
    // The keyboard is on the way to compare with another.
    await expect(token).toBeFocused()
  })
})

test('keeps the comment being written in sight under its file and over the composer, and discards what waits once asked', async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    const wide = `\tvar sink = []string{${Array.from({ length: 24 }, (_, i) => `"term${i}"`).join(', ')}}`
    const body = Array.from({ length: 60 }, (_, i) => `func F${i}() {}`).join('\n')
    writeFileSync(join(dir, 'parse.go'), `package parse\n\nfunc Parse() {\n${wide}\n}\n\n${body}\n`)
    await paired(page)
    await changes(page)
    await row(page, 'parse.go').click()
    // A line wider than the phone wraps, and nothing scrolls sideways.
    const long = line(page, 'term23')
    await expect(long).toBeVisible()
    expect((await long.boundingBox())?.height ?? 0).toBeGreaterThan(40)
    const sideways = await page.evaluate(() =>
      [...document.querySelectorAll('.p-body, .diff')].some((e) => e.scrollWidth > e.clientWidth + 1),
    )
    expect(sideways).toBe(false)
    // The box a comment is written in comes into sight whole, above the
    // composer, under the file's switcher.
    const at = begin(page, 'func F59() {}')
    await at.click()
    const add = page.getByRole('button', { name: 'Add to review' })
    const field = page.getByRole('textbox', { name: 'Comment' })
    await expect(field).toBeFocused()
    const fits = async () => {
      const top = await page.locator('.fswitch').boundingBox()
      const box = await field.boundingBox()
      const last = await add.boundingBox()
      const foot = await page.locator('.p-bottom').boundingBox()
      return (
        !!top && !!box && !!last && !!foot && box.y >= top.y + top.height - 0.5 && last.y + last.height <= foot.y + 0.5
      )
    }
    await expect.poll(fits).toBe(true)
    await expect(add).toBeDisabled()
    // Added from the keyboard, it is a note under its line, and the
    // keyboard is back on its line.
    await field.fill('one is enough')
    await field.press('Control+Enter')
    const note = page.locator('.cnote')
    await expect(note.locator('.cn-t')).toHaveText('one is enough')
    await expect(at).toBeFocused()
    // A keyboard on the screen takes half of it while another is written:
    // the box shows whole between the file's switcher and the composer.
    const size = page.viewportSize() ?? { width: 390, height: 844 }
    await page.setViewportSize({ width: size.width, height: 460 })
    const next = begin(page, 'func F57() {}')
    await next.click()
    await expect(field).toBeFocused()
    await expect.poll(fits).toBe(true)
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(next).toBeFocused()
    await page.setViewportSize(size)
    // Discarding what waits asks first, the keyboard on Keep.
    await page.getByRole('button', { name: '1 file' }).click()
    const review = page.locator('.ch-review')
    await expect(review).toContainText('1 comment in review')
    await review.getByRole('button', { name: 'Discard…' }).click()
    await expect(review).toContainText('The comment goes for good.')
    await expect(review.getByRole('button', { name: 'Keep' })).toBeFocused()
    await review.getByRole('button', { name: 'Keep' }).click()
    await expect(review).toContainText('1 comment in review')
    await expect(review.getByRole('button', { name: 'Discard…' })).toBeFocused()
    await review.getByRole('button', { name: 'Discard…' }).click()
    await review.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(review).toHaveCount(0)
    await row(page, 'parse.go').click()
    await expect(note).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Send review' })).toHaveCount(0)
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
    await changes(page)
    await row(page, 'indent.go').click()
    const codes = page.locator('.diff .dc')
    await expect(codes).toHaveCount(6)
    // Where each line begins and where its code begins, and each of the
    // lines it takes on the screen, whatever runs its colours part it in.
    // A column is measured from where spaces put the code, as the eye reads
    // one: one glyph's own box is not one in every engine.
    const shown = await codes.evaluateAll((all) =>
      all.map((code) => {
        const texts: Text[] = []
        const walk = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n; n = walk.nextNode()) texts.push(n as Text)
        // point is the text and the offset in it of the line's character i.
        const point = (i: number): [Text, number] => {
          let k = i
          for (const t of texts) {
            if (k < t.data.length) return [t, k]
            k -= t.data.length
          }
          const last = texts.at(-1) as Text
          return [last, last.data.length]
        }
        const whole = code.textContent ?? ''
        const at = whole.search(/\S/)
        const range = document.createRange()
        const leftOf = (i: number) => {
          range.setStart(...point(i))
          range.setEnd(...point(i + 1))
          return range.getBoundingClientRect().left
        }
        range.setStart(...point(at))
        range.setEnd(...point(whole.length))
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

test("colours a patch's code lightly as its file's language is, and leaves it text", async ({ page }) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    writeFileSync(join(dir, 'lex.ts'), "export const name = 'lex' // the name\n")
    writeFileSync(join(dir, 'NOTES.md'), '# if it lexes\n')
    await paired(page)
    await changes(page)
    await row(page, 'lex.ts').click()
    const code = line(page, 'export const').locator('.dc')
    await expect(code).toHaveText("export const name = 'lex' // the name")
    await expect(code.locator('.tk-k')).toHaveText(['export', 'const'])
    await expect(code.locator('.tk-s')).toHaveText("'lex'")
    await expect(code.locator('.tk-c')).toHaveText('// the name')
    // A file the page knows no language of stays plain.
    await page.locator('.fs-back').click()
    await row(page, 'NOTES.md').click()
    await expect(line(page, '# if it lexes').locator('[class^="tk-"]')).toHaveCount(0)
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
    await changes(page)
    const why = async (file: string, said: string) => {
      await row(page, file).click()
      await expect(page.locator('.ch-patch .ch-why')).toHaveText(said)
      await page.locator('.fs-back').click()
    }
    await expect(row(page, 'parse.go').locator('.ch-l')).toHaveText('=')
    await why('parse.go', 'Nothing of it differs from main now.')
    await why('empty.go', 'It is empty.')
    await why('logo.png', 'tmag shows no lines of a binary file.')
    await row(page, 'run.sh').click()
    await expect(page.locator('.dl-m .dc')).toHaveText(['new file mode 100755'])
    await expect(page.locator('.dl-a')).toHaveCount(2)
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
    await changes(page)
    const parse = row(page, 'parse.go')
    await expect(parse.locator('.ch-tag')).toHaveText('unmerged')
    head = true
    await page.reload()
    await expect(parse.locator('.ch-l')).toHaveText('U')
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
    await changes(page)
    // A directory in no repository: nothing failed, and nothing to read again.
    await expect(page.locator('.ch-empty-t')).toHaveText('No changes to show')
    await expect(page.locator('.ch-empty-s')).toHaveText('Its directory is in no git repository.')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Read again' })).toHaveCount(0)
    list = ''
    person(`tmag send ${api.session} 'look again'`)
    // A file larger than tmag reads.
    const parse = row(page, 'parse.go')
    await parse.click()
    await expect(page.locator('.ch-patch .ch-why')).toHaveText(
      'No patch: parse.go is larger than the 8 MiB tmag reads.',
    )
    await expect(page.getByRole('button', { name: 'Read again' })).toHaveCount(0)
    await page.locator('.fs-back').click()
    // A patch the computer did not give in time, read again.
    patch = 'busy'
    await parse.click()
    await expect(page.locator('.ch-patch .is-unread .ch-note-t')).toHaveText('Its patch was not read: not now.')
    patch = ''
    await page.locator('.ch-patch .is-unread').getByRole('button', { name: 'Read again' }).click()
    await expect(page.locator('.dl-a')).toHaveCount(2)
    // What was read stays when tmag refuses to read it again.
    await idle(api)
    list = 'repository'
    person(`tmag send ${api.session} 'look again'`)
    await expect(page.locator('.changes > .is-stale')).toHaveText(
      'Not read again: Its directory is in no git repository. It shows what was read before.',
    )
    await expect(page.locator('.changes > .is-stale').getByRole('button')).toHaveCount(0)
    await expect(page.locator('.dl-a')).toHaveCount(2)
  })
})

test("shows every file's patch beside the list under a head that sticks, with a table of the files, and lines that scroll sideways", async ({
  browser,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    const wide = `\tvar sink = []string{${Array.from({ length: 40 }, (_, i) => `"term${i}"`).join(', ')}}`
    const body = Array.from({ length: 60 }, (_, i) => `func F${i}() {}`).join('\n')
    mkdirSync(join(dir, 'lex'), { recursive: true })
    writeFileSync(join(dir, 'lex', 'lex.go'), `package lex\n\nfunc Lex() {\n${wide}\n}\n\n${body}\n`)
    const d = await desktop(browser)
    const { page } = d
    await changes(page)
    // The table lists the files in tmag's order, what git tracks first.
    const toc = page.getByRole('navigation', { name: 'Files' })
    await expect(toc.locator('.toc-row .ch-name')).toHaveText(['parse.go', 'lex.go'])
    await expect(toc.locator('.toc-row', { hasText: 'lex.go' })).toHaveAccessibleName(
      compares() ? 'new lex/lex.go untracked +66' : 'untracked lex/lex.go +66',
    )
    // Every file's patch follows the one before, in one gutter.
    const parseHead = page.locator('.dfile-h[data-file="parse.go"]')
    const lexHead = page.locator('.dfile-h[data-file="lex/lex.go"]')
    await expect(page.locator('.dfile')).toHaveCount(2)
    await expect(line(page, 'func Parse() {}').locator('.ln')).toHaveText('3')
    await expect(line(page, 'func Lex() {')).toBeVisible()
    // A line keeps its width: the patch scrolls sideways, and nothing else.
    const long = line(page, 'term39')
    expect((await long.boundingBox())?.height).toBe(20)
    const [patch, pane] = await Promise.all(
      [long.locator('xpath=ancestor::div[contains(@class, "diff")]'), page.locator('.lens-pane')].map((l) =>
        l.evaluate((e) => e.scrollWidth > e.clientWidth + 1),
      ),
    )
    expect(patch).toBe(true)
    expect(pane).toBe(false)
    // The table takes the person to a file, whose head sticks over its
    // patch as it scrolls by.
    await toc.locator('.toc-row', { hasText: 'lex.go' }).click()
    await expect(lexHead).toBeFocused()
    const top = async () => {
      const [head, scroller] = await Promise.all([lexHead.boundingBox(), page.locator('.lens-pane').boundingBox()])
      return Math.round((head?.y ?? 0) - (scroller?.y ?? 0))
    }
    await expect.poll(top).toBe(0)
    await page.locator('.lens-pane').evaluate((e) => {
      e.scrollTop += 600
    })
    await expect.poll(top).toBe(0)
    await expect(line(page, 'func Lex() {')).not.toBeInViewport()
    // Past its rounded corners shows the stage's ground, never its patch.
    const corners = await lexHead.evaluate((h) => {
      const r = h.getBoundingClientRect()
      return [r.left + 1, r.right - 1].map((x) => !!document.elementFromPoint(x, r.top + 1)?.closest('.ch-patch'))
    })
    expect(corners).toEqual([false, false])
    // A line's number begins a comment, in a box at the code's column; Enter adds it.
    const at = begin(page, 'func F40() {}')
    await at.click()
    const field = page.getByRole('textbox', { name: 'Comment' })
    await expect(field).toBeFocused()
    const code = (await line(page, 'func F40() {}').locator('.dc').boundingBox())?.x ?? -1
    expect(Math.abs(((await page.locator('.cbox').boundingBox())?.x ?? 0) - code)).toBeLessThan(1)
    await field.fill('split it')
    await field.press('Enter')
    await expect(page.locator('.cnote .cn-t')).toHaveText('split it')
    expect(Math.abs(((await page.locator('.cnote').boundingBox())?.x ?? 0) - code)).toBeLessThan(1)
    await expect(at).toBeFocused()
    await expect(page.locator('.ch-review')).toContainText('1 comment in review')
    // At the foot of what shows, the box comes into sight whole, over the
    // composer and the review it holds.
    const low = line(page, 'func F50() {}')
    await low.evaluate((e) => e.scrollIntoView({ block: 'end' }))
    await low.locator('button.ln-g').focus()
    await page.keyboard.press('Enter')
    await expect(field).toBeFocused()
    await expect
      .poll(async () => {
        const [box, island] = await Promise.all([
          page.locator('.cbox').boundingBox(),
          page.locator('.island').boundingBox(),
        ])
        return !!box && !!island && box.y + box.height <= island.y
      })
      .toBe(true)
    await page.getByRole('button', { name: 'Cancel' }).click()
    // Its head folds a file.
    await parseHead.click()
    await expect(parseHead).toHaveAttribute('aria-expanded', 'false')
    await expect(line(page, 'func Parse() {}')).toHaveCount(0)
    await parseHead.click()
    await expect(line(page, 'func Parse() {}')).toBeVisible()
    await page.locator('.ch-review').getByRole('button', { name: 'Discard…' }).click()
    await page.locator('.ch-review').getByRole('button', { name: 'Discard', exact: true }).click()
    await d.context.close()
  })
})

test("keeps a file's head where it was as its patch folds from where it sticks, and marks where the person lands, a file or a comment", async ({
  browser,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    const funcs = (name: string) => Array.from({ length: 80 }, (_, i) => `func ${name}${i}() {}`).join('\n')
    writeFileSync(join(dir, 'a.go'), `package parse\n\n${funcs('A')}\n`)
    writeFileSync(join(dir, 'b.go'), `package parse\n\n${funcs('B')}\n`)
    const d = await desktop(browser)
    const { page } = d
    await changes(page)
    const toc = page.getByRole('navigation', { name: 'Files' })
    const pane = page.locator('.lens-pane')
    const a = page.locator('.dfile-h[data-file="a.go"]')
    const b = page.locator('.dfile-h[data-file="b.go"]')
    const top = async () => {
      const [head, scroller] = await Promise.all([a.boundingBox(), pane.boundingBox()])
      return Math.round((head?.y ?? 0) - (scroller?.y ?? 0))
    }
    /** How far a disclosure's chevron turned. */
    const turned = (control: Locator) => () => control.locator('svg.i').evaluate((e) => getComputedStyle(e).rotate)
    await expect(toc.locator('.toc-row')).toHaveCount(3)
    await expect.poll(turned(toc.locator('.toc-h'))).toBe('90deg')
    // The table folds shut and open again.
    const shutting = seen(page, '.toc > .fold.out')
    await toc.locator('.toc-h').click()
    expect((await shutting).names).toContain('fold-close')
    await expect(toc.locator('.toc-row')).toHaveCount(0)
    await expect.poll(turned(toc.locator('.toc-h'))).toBe('none')
    const opening = seen(page, '.toc > .fold')
    await toc.locator('.toc-h').click()
    expect((await opening).names).toContain('fold-open')
    // It takes the person to a file, whose head is marked as they land.
    await toc.locator('.toc-row', { hasText: 'a.go' }).click()
    await expect(a).toHaveClass(/\bis-flash\b/)
    await expect.poll(top).toBe(0)
    await expect(a).not.toHaveClass(/\bis-flash\b/)
    // A file's head gives way at once under a press, as opaque as it was
    // over what scrolls under it, and nothing folds where the press is let
    // go elsewhere.
    const at = await a.boundingBox()
    if (!at) throw new Error('no head for a.go')
    const looks = () =>
      a.evaluate((e) => {
        const s = getComputedStyle(e)
        return { duration: s.transitionDuration.split(',')[0], background: s.backgroundColor }
      })
    const still = (await looks()).background
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
    await page.mouse.down()
    const pressed = await looks()
    expect(pressed.duration).toBe('0s')
    expect(pressed.background).not.toBe(still)
    expect(pressed.background).not.toBe(await tint(page, '--raised-hover'))
    expect(pressed.background).not.toMatch(/\/ /)
    await page.mouse.move(at.x + at.width / 2, at.y + 200)
    await page.mouse.up()
    await expect(a).toHaveAttribute('aria-expanded', 'true')
    // Scrolled into its patch, its head sticks; folded from there, it stays
    // where it was as the patch folds away, and the next file comes up
    // under it.
    await pane.evaluate((e) => {
      e.scrollTop += 900
    })
    await expect.poll(top).toBe(0)
    await expect(line(page, 'func A0() {}')).not.toBeInViewport()
    const folding = seen(page, '.dfile > .fold.out')
    await a.click()
    expect((await folding).names).toContain('fold-close')
    await expect(line(page, 'func A40() {}')).toHaveCount(0)
    expect(await top()).toBe(0)
    await expect.poll(turned(a)).toBe('none')
    await expect.poll(turned(b)).toBe('90deg')
    const [folded, next] = await Promise.all([a.boundingBox(), b.boundingBox()])
    expect(Math.round((next?.y ?? 0) - (folded?.y ?? 0) - (folded?.height ?? 0))).toBe(16)
    // Unfolded, its patch grows back under it.
    const unfolding = seen(page, '.dfile:has(> [data-file="a.go"]) > .fold')
    await a.click()
    expect((await unfolding).names).toContain('fold-open')
    await expect(line(page, 'func A0() {}')).toBeVisible()
    // The box a comment is written in grows out of its line; added, the
    // comment lands marked, as the box folds back into the line.
    const growing = seen(page, '.diff .fold')
    await begin(page, 'func A1() {}').click()
    expect((await growing).names).toContain('fold-open')
    const field = page.getByRole('textbox', { name: 'Comment' })
    await expect(field).toBeFocused()
    await field.fill('name it')
    const closing = seen(page, '.diff .fold.out')
    await field.press('Enter')
    expect((await closing).names).toContain('fold-close')
    const note = page.locator('.cnote')
    await expect(note).toHaveClass(/\bis-flash\b/)
    await expect(note).not.toHaveClass(/\bis-flash\b/)
    await expect(field).toHaveCount(0)
    await page.locator('.ch-review').getByRole('button', { name: 'Discard…' }).click()
    await page.locator('.ch-review').getByRole('button', { name: 'Discard', exact: true }).click()
    await d.context.close()
  })
})

test("slides a phone's file in from the side the person moves to, as a page, and in place where the person asks for less motion", async ({
  page,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    writeFileSync(join(dir, 'lex.go'), 'package parse\n\nfunc Lex() {}\n')
    await paired(page)
    await changes(page)
    await expect(listed(page)).toHaveText(['parse.go', 'lex.go'])
    // A file opened from the list comes in from the right, and so does the
    // next; the file before, and the list, from the left. What moves past
    // the column's edge scrolls nothing sideways.
    const rest = await page.locator('.ch-phone').evaluate((e) => e.getBoundingClientRect().left)
    const move = async (go: () => Promise<void>) => {
      const moving = seen(page, '.ch-phone.is-moving')
      const spill = page.evaluate(
        () =>
          new Promise<number>((done) => {
            const look = () => {
              const body = document.querySelector('.ch-phone.is-moving')?.closest('.p-body')
              if (body) done(body.scrollWidth - body.clientWidth)
              else requestAnimationFrame(look)
            }
            requestAnimationFrame(look)
          }),
      )
      await go()
      const m = await moving
      expect(m.names).toContain('from-side')
      expect(await spill).toBeLessThanOrEqual(0)
      await expect(page.locator('.ch-phone')).not.toHaveClass(/\bis-moving\b/)
      return m.x - rest
    }
    expect(await move(() => row(page, 'parse.go').click())).toBeGreaterThan(0)
    await expect(page.locator('.fs-name')).toHaveText('parse.go1/2')
    expect(await move(() => page.getByRole('button', { name: 'Next file' }).click())).toBeGreaterThan(0)
    await expect(page.locator('.fs-name')).toHaveText('lex.go2/2')
    expect(await move(() => page.getByRole('button', { name: 'Previous file' }).click())).toBeLessThan(0)
    expect(await move(() => page.getByRole('button', { name: '2 files' }).click())).toBeLessThan(0)
    await expect(listed(page)).toHaveText(['parse.go', 'lex.go'])
    // Where the person asks for less motion, it comes in place.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const ran = page.evaluate(
      () =>
        new Promise<number>((done) =>
          document.addEventListener('animationend', (e) => {
            if ((e.target as Element).classList.contains('ch-phone')) done(e.elapsedTime)
          }),
        ),
    )
    await row(page, 'parse.go').click()
    expect(await ran).toBeLessThan(0.001)
    await expect(page.locator('.fs-name')).toHaveText('parse.go1/2')
  })
})

test('reads a patch beside the list as its file comes near, and again as the session reports while it is near', async ({
  browser,
}) => {
  test.skip(!serves('changes'), 'tmag shows changes after 0.7.0')
  await repository(api, async (dir) => {
    for (let i = 0; i < 24; i++) {
      const name = `f${String(i).padStart(2, '0')}.go`
      writeFileSync(
        join(dir, name),
        `package parse\n\n${Array.from({ length: 30 }, (_, j) => `// ${name} ${j}`).join('\n')}\n`,
      )
    }
    const d = await desktop(browser)
    const { page } = d
    const read: string[] = []
    page.on('request', (r) => {
      const file = new URL(r.url()).searchParams.get('file')
      if (file) read.push(file)
    })
    await changes(page)
    await expect(line(page, 'func Parse() {}')).toBeVisible()
    // What is far below is not read until the person gets near it.
    expect(read).toContain('parse.go')
    expect(read).not.toContain('f23.go')
    // Patches grow as they are read: the person scrolls on until the
    // last stays in sight.
    await expect(async () => {
      await page.locator('.lens-pane').evaluate((e) => {
        e.scrollTop = e.scrollHeight
      })
      await expect(line(page, '// f23.go 29')).toBeInViewport({ timeout: 500 })
    }).toPass()
    // A report of the session reads again what is near, and nothing else.
    const before = read.length
    person(`tmag send ${api.session} 'look again'`)
    await expect.poll(() => read.slice(before)).toContain('f23.go')
    expect(read.slice(before)).not.toContain('parse.go')
    await idle(api)
    await d.context.close()
  })
})

test('shows what a place agents left changed since main, its commits, and its patches, which take no comment', async ({
  page,
  browser,
}) => {
  test.skip(!compares(), 'tmag compares with a base after 0.8.0')
  const d = process.env.TMAG_E2E_DIR ?? ''
  const dir = join(d, 'work', 'left-place')
  const git = (...args: string[]) =>
    person(`git -C ${dir} -c user.name=t -c user.email=t@example.com ${args.map((a) => `'${a}'`).join(' ')}`)
  mkdirSync(dir, { recursive: true })
  try {
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'retry.go'), 'package retry\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    git('checkout', '-q', '-b', 'fix/retry')
    writeFileSync(join(dir, 'retry.go'), 'package retry\n\nfunc Retry() {}\n')
    git('commit', '-q', '-a', '-m', 'fix: retry')
    writeFileSync(join(dir, 'notes.md'), 'try again\n')
    const at = encodeURIComponent(realpathSync(dir))
    await paired(page)
    await page.goto(`/#/d/${at}`)
    // As a session's: since main, with the commits its branch made.
    const token = page.locator('.ch-base')
    await expect(token).toHaveText('since main')
    await page.getByRole('button', { name: '1 commit' }).click()
    await expect(page.locator('.commits .c-msg')).toHaveText(['fix: retry'])
    await expect(listed(page)).toHaveText(['retry.go', 'notes.md'])
    await expect(row(page, 'notes.md').locator('.ch-tag')).toHaveText('untracked')
    // A patch is read in the place's work tree, since the very commit the list compared with.
    const read = page.waitForRequest((r) => new URL(r.url()).searchParams.get('file') === 'retry.go')
    await row(page, 'retry.go').click()
    const asked = new URL((await read).url()).searchParams
    expect(asked.get('dir')).toBe(realpathSync(dir))
    expect(asked.get('base')).toMatch(/^[0-9a-f]{40}$/)
    await expect(line(page, 'func Retry() {}')).toHaveClass(/dl-a/)
    await expect(page.locator('button.ln-g')).toHaveCount(0)
    await page.locator('.fs-back').click()
    await expect(page.locator('.ch-review')).toHaveCount(0)
    // Only what is not committed, and back to main.
    await token.click()
    await page.getByRole('button', { name: 'Uncommitted only' }).click()
    await expect(token).toHaveText('Uncommitted')
    await expect(listed(page)).toHaveText(['notes.md'])
    await token.click()
    await page.getByRole('textbox', { name: 'Base' }).fill('main')
    await page.getByRole('button', { name: 'Compare', exact: true }).click()
    await expect(listed(page)).toHaveText(['retry.go', 'notes.md'])
    await expect(token).toBeFocused()
    // Beside the list, every file's patch follows, as a session's do.
    const w = await desktop(browser)
    await w.page.goto(`/#/d/${at}`)
    await expect(w.page.locator('.ch-base')).toHaveText('since main')
    await expect(w.page.locator('.dfile')).toHaveCount(2)
    await expect(line(w.page, 'func Retry() {}')).toBeVisible()
    await expect(w.page.locator('button.ln-g')).toHaveCount(0)
    await w.context.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
