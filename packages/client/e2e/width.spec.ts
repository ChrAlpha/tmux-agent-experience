import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page } from '@playwright/test'
import { another, desktop, infoAs, paired, picked, row, settled, silent, test, watchable } from './helpers'
import { type Agent, person, tmux } from './world'

// A place whose every name runs past a phone's width: its project, its
// branch, the window its agent runs in, a prompt and its reply that never
// break, a file deep in it and one beside it; and a pane in a directory of
// its own.
const project = 'orchestration-service-for-distributed-agents-with-a-very-long-repository-name'
const branch = 'feature/make-the-new-session-sheet-hold-a-path-as-long-as-this-one-without-moving'
const deep = 'internal/very/deeply/nested/package/directories/that/go/on'
const name = 'handler_with_a_long_name_test.go'
const untracked = 'an-untracked-file-with-a-name-that-goes-on-and-on-and-on-and-on.md'
const prompt = `https://example.com/orchestration/${'segment-without-a-break-'.repeat(6)}end`
const long: Agent = {
  name: 'window-named-for-the-orchestration-service-refactor',
  agent: 'claude',
  session: '7a000000-0000-7000-8000-00000000007a',
  at: '',
}

// A tool named as long as an MCP server's tools are: every Bash a computer
// reports, as what a session asks and in a read of what it asks, is it.
const tool = 'mcp__plugin_github_github__pull_request_review_write'
const renamed = async (page: Page) => {
  await page.addInitScript((tool) => {
    const real = window.fetch.bind(window)
    const rename = (s: string) => s.replaceAll('"tool":"Bash"', `"tool":"${tool}"`)
    window.fetch = async (input, init) => {
      const res = await real(input, init)
      if (!String(input).includes('/v2/watch') || !res.body) return res
      const [decoder, encoder] = [new TextDecoder(), new TextEncoder()]
      let held = ''
      const body = res.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            held += decoder.decode(chunk, { stream: true })
            const end = held.lastIndexOf('\n') + 1
            if (end) out.enqueue(encoder.encode(rename(held.slice(0, end))))
            held = held.slice(end)
          },
          flush(out) {
            if (held) out.enqueue(encoder.encode(rename(held)))
          },
        }),
      )
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
    }
  }, tool)
  await page.route(
    (url) => url.pathname === '/v2/request',
    async (route) => {
      const res = await route.fetch()
      await route.fulfill({ response: res, body: (await res.text()).replaceAll('"tool":"Bash"', `"tool":"${tool}"`) })
    },
  )
}

// overruns lists what runs past where the page draws it: the page itself,
// sideways; text past a box the page paints, or cut by a box that ends it
// in no ellipsis. Code and a screen scroll in boxes of their own, and what
// only assistive technology reads is drawn nowhere.
const overruns = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = []
    const root = document.documentElement
    if (root.scrollWidth > root.clientWidth)
      found.push(`the page scrolls sideways by ${root.scrollWidth - root.clientWidth}px`)
    const paints = (s: CSSStyleDeclaration) =>
      s.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
      s.boxShadow !== 'none' ||
      (s.borderLeftStyle !== 'none' && s.borderLeftWidth !== '0px') ||
      (s.borderRightStyle !== 'none' && s.borderRightWidth !== '0px')
    const named = (e: Element) => e.tagName.toLowerCase() + [...e.classList].map((c) => `.${c}`).join('')
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const text = n.textContent?.trim().slice(0, 40)
      const at = n.parentElement
      if (!text || !at || at.closest('.hidden, [inert], [aria-hidden="true"], svg')) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const rects = [...range.getClientRects()].filter((r) => r.width && r.height)
      if (!rects.length) continue
      const left = Math.min(...rects.map((r) => r.left))
      const right = Math.max(...rects.map((r) => r.right))
      // The box whose line holds the text, which may end it in an ellipsis.
      let line: Element = at
      while (['inline', 'contents'].includes(getComputedStyle(line).display) && line.parentElement)
        line = line.parentElement
      for (let a: Element | null = at; a && a !== root; a = a.parentElement) {
        const s = getComputedStyle(a)
        if (/auto|scroll/.test(s.overflowX)) break
        const box = a.getBoundingClientRect()
        if (left >= box.left - 0.5 && right <= box.right + 0.5) continue
        if (/hidden|clip/.test(s.overflowX)) {
          if (a !== line || s.textOverflow !== 'ellipsis')
            found.push(`"${text}" is cut by ${named(a)}, with no ellipsis`)
          break
        }
        if (s.display !== 'inline' && paints(s)) {
          found.push(`"${text}" runs past ${named(a)}`)
          break
        }
      }
    }
    return [...new Set(found)]
  })

// still waits for what moves on the page to come to rest, as a page that
// slides in or a sheet that rises.
const still = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ).then(() => undefined),
  )

// whole says whether all an element shows is in sight: nothing of it cut,
// by itself or by what holds it.
const whole = (l: Locator) =>
  l.evaluate((e) => {
    const r = e.getBoundingClientRect()
    if (getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1) return false
    for (let a = e.parentElement; a; a = a.parentElement) {
      if (getComputedStyle(a).overflowX === 'visible') continue
      const box = a.getBoundingClientRect()
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5) return false
    }
    return r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5
  })

// ends says whether a path keeps its end in sight.
const ends = (l: Locator) =>
  l.evaluate((e) => {
    const shown = e.querySelector('bdi')?.getBoundingClientRect()
    return !!shown && shown.right <= e.getBoundingClientRect().right + 0.5
  })

// shown shows the session in the list, under Idle's head, which folds it.
async function shown(page: Page) {
  const head = page.getByRole('region', { name: 'Idle', exact: true }).getByRole('heading').getByRole('button')
  await expect(async () => {
    if ((await head.getAttribute('aria-expanded')) === 'false') await head.click()
    await expect(row(page, long)).toBeVisible({ timeout: 1000 })
  }).toPass()
}

// leaf says whether a path shows its last part whole.
const leaf = (l: Locator) =>
  l.evaluate((e) => {
    const path = e.querySelector('bdi')?.firstChild
    if (!path?.textContent) return false
    const last = document.createRange()
    last.setStart(path, path.textContent.lastIndexOf('/') + 1)
    last.setEnd(path, path.textContent.length)
    const shown = last.getBoundingClientRect()
    const box = e.getBoundingClientRect()
    return shown.left >= box.left - 0.5 && shown.right <= box.right + 0.5
  })

// bare says whether every line of a computer's facts begins and ends with a
// fact, at the line's start, and never with the dot between two.
const bare = (l: Locator) =>
  l.evaluate((e) => {
    const edge = e.getBoundingClientRect().left
    const lines = new Map<number, { left: number; dot: boolean }[]>()
    const texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      if (n.parentElement?.closest('.hidden')) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      for (const r of range.getClientRects()) {
        if (!r.width) continue
        const line = lines.get(Math.round(r.top)) ?? []
        line.push({ left: r.left, dot: n.textContent?.trim() === '·' })
        lines.set(Math.round(r.top), line)
      }
    }
    return [...lines.values()].every((line) => {
      line.sort((a, b) => a.left - b.left)
      return !line[0]?.dot && !line.at(-1)?.dot && (line[0]?.left ?? 0) <= edge + 0.5
    })
  })

test('keeps every line within its width, its names giving way to the facts beside them, on the narrowest phone and on a desk', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000)
  const dir = join(process.env.TMAG_E2E_DIR ?? '', 'work', project)
  mkdirSync(join(dir, deep), { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  git('init', '-q', '-b', branch)
  writeFileSync(join(dir, '.gitignore'), 'out\n*.jsonl\n')
  writeFileSync(join(dir, deep, name), 'package on\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  writeFileSync(
    join(dir, deep, name),
    `package on\n\nfunc Handler() string { return "${'a-very-long-string-literal-'.repeat(6)}" }\n`,
  )
  writeFileSync(join(dir, untracked), 'x\n')
  const agent = await another(long.name, long.session, { FAKE_ANSWER: '1' }, dir)
  const pane = await silent(`pane-in-a-directory-${'named-at-length-'.repeat(4)}`)
  const desk = await desktop(browser)
  try {
    person(`tmag send ${long.session} ${prompt}`)
    await expect.poll(agent.state).toBe('working')
    await expect.poll(agent.state).toBe('idle')
    await paired(page)
    const watch = await watchable(page)
    await page.setViewportSize({ width: 320, height: 720 })
    const phone = (p: Page) => p === page
    const session = `/#/s/${long.session}`
    const screens: [string, string, (p: Page) => Promise<unknown>][] = [
      ['the list', '/#/', (p) => shown(p)],
      ['the turns', session, (p) => expect(p.getByText(`answered: ${prompt}`).first()).toBeVisible()],
      ['the screen', `${session}/screen`, (p) => expect(p.locator('.ink-screen')).toBeVisible()],
      ['the changes', `${session}/changes`, (p) => expect(p.locator(phone(p) ? '.frow' : '.dfile-h')).toHaveCount(2)],
      [
        'the place',
        `/#/d/${encodeURIComponent(dir)}`,
        (p) => expect(p.locator(phone(p) ? '.frow' : '.dfile-h')).toHaveCount(2),
      ],
      [
        'the start sheet',
        `/#/start/${encodeURIComponent(dir)}`,
        async (p) => {
          await settled(p)
          await picked(p).click()
          await expect(p.locator('.lc-place').first()).toBeVisible()
        },
      ],
      ['the computers', '/#/settings', (p) => expect(p.locator('.comp .crow-s')).toBeVisible()],
      ['a pane', `/#/p/${encodeURIComponent(pane.pane.id)}`, (p) => expect(p.locator('.ink-screen')).toBeVisible()],
    ]
    for (const p of [page, desk.page]) {
      for (const [what, at, ready] of screens) {
        await p.goto(at)
        await ready(p)
        await still(p)
        expect.soft(await overruns(p), `${what} at ${phone(p) ? 320 : 1280} px`).toEqual([])
      }
    }

    // On a phone a session's state and since when stay whole beside a
    // branch as long as its name; the agent and the time in its row, a changed file's
    // count; a path keeps its end; who runs in a place takes a line of its
    // own on a phone; and a computer's facts begin no line with a dot.
    await page.goto(session)
    const state = page.locator('.p-sub:not([inert] *)').getByText(/^idle/)
    await expect(state).toBeVisible()
    await still(page)
    expect.soft(await whole(state)).toBe(true)
    for (const p of [page, desk.page]) {
      await p.goto('/#/')
      await shown(p)
      await still(p)
      for (const fact of ['.tag', '.row-time']) expect.soft(await whole(row(p, long).locator(fact))).toBe(true)
    }
    await page.goto(`${session}/changes`)
    const file = page.locator('.frow', { hasText: '_test.go' })
    await expect(file).toBeVisible()
    await still(page)
    expect.soft(await ends(file.locator('.ch-dir'))).toBe(true)
    expect.soft(await ends(file.locator('.ch-name'))).toBe(true)
    expect.soft(await whole(file.locator('.ch-stat'))).toBe(true)
    await page.goto(`/#/start/${encodeURIComponent(dir)}`)
    await settled(page)
    await picked(page).click()
    const place = page.locator('.lc-place', { has: page.locator('.lc-place-name', { hasText: /^api$/ }) })
    await expect(place).toContainText('Claude Code runs here')
    await still(page)
    expect.soft(await leaf(place.locator('.lc-place-path'))).toBe(true)
    for (const fact of ['.lc-place-busy', '.lc-place-at']) expect.soft(await whole(place.locator(fact))).toBe(true)
    await page.goto('/#/settings')
    const facts = page.locator('.comp .crow-s')
    await expect(facts).toBeVisible()
    await still(page)
    expect.soft(await bare(facts)).toBe(true)

    // A computer that stops answering, beside a branch as long as its name,
    // says so; one whose tmag is too old says what to do.
    await page.goto(session)
    await watch.down()
    await expect(page.locator('.p-sub:not([inert] *)')).toContainText('not answering', { timeout: 20_000 })
    await still(page)
    expect.soft(await overruns(page), 'a computer not answering at 320 px').toEqual([])
    await watch.up()
    const info = (url: URL) => url.pathname === '/v2/info'
    await page.route(info, (route) => infoAs(route, { version: '0.10.2' }))
    await page.goto('/#/settings')
    await page.reload()
    await expect(page.locator('.comp .crow-s')).toContainText('older than this page needs')
    await still(page)
    expect.soft(await overruns(page), 'a computer too old at 320 px').toEqual([])
    expect.soft(await bare(page.locator('.comp .crow-s'))).toBe(true)
    await page.unroute(info)
    await page.reload()

    // What it asks, in its turns and on the bar that decides it.
    person(`tmag send ${long.session} block`)
    await expect.poll(agent.state).toBe('blocked')
    for (const p of [page, desk.page]) {
      await p.goto(session)
      const kind = p.locator('.decision .db-kind')
      await expect(kind).toHaveText('Bash')
      await expect(p.locator('.decision .db-detail')).toHaveText('date')
      await still(p)
      expect.soft(await kind.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
      if (phone(p)) {
        const live = p.locator('.p-sub .meta-keep')
        await expect(live).toContainText('asks permission')
        expect.soft(await whole(live)).toBe(true)
      }
      await renamed(p)
      await p.reload()
      await expect(p.locator('.ask')).toContainText(tool)
      await still(p)
      expect.soft(await overruns(p), `what it asks at ${phone(p) ? 320 : 1280} px`).toEqual([])
      await p.goto('/#/')
      await expect(row(p, long)).toContainText(tool.slice(0, 8))
      await still(p)
      expect.soft(await overruns(p), `a row asking at ${phone(p) ? 320 : 1280} px`).toEqual([])
    }
  } finally {
    // A line other than "yes" refuses the dialog, and "/end" ends a turn.
    tmux('send-keys', '-t', `main:${long.name}`, '-l', '/end')
    tmux('send-keys', '-t', `main:${long.name}`, 'Enter')
    agent.stop()
    rmSync(dir, { recursive: true, force: true })
    pane.stop()
    await desk.context.close()
  }
})
