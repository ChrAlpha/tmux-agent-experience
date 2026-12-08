import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect } from '@playwright/test'
import { api, chevron, idle, open, paired, repository, test, turned } from './helpers'
import { compares, person, said, serves } from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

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
