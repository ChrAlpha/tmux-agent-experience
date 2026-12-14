import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Browser, test as base, expect, type Locator, type Page, type Route } from '@playwright/test'
import type { Credential } from '../src/contract'
import { type Agent, type At, agents, credential, origin, person, session, tmux, tmuxOn } from './world'

export const { api, web, docs, ops } = agents

// What the page's Content-Security-Policy refused while a test ran, on the
// test's page and on every page `desktop` opened for it.
let refused: string[] = []
const watch = (page: Page) =>
  page.on('console', (m) => m.text().includes('Content Security Policy') && refused.push(m.text()))

// test is Playwright's, with what every test ends on: no read the page polls
// for left in a test's route, every agent idle again, and nothing the page's
// Content-Security-Policy refused while the test ran, on any page it opened:
// anything the page should not load. Every test fails on one. An agent the
// test left asking or working is first brought back to idle, so that the
// tests after it, which share the world's agents, do not fail on it too.
export const test = base.extend<{ guard: undefined }>({
  guard: [
    async ({ page }, use) => {
      refused = []
      watch(page)
      await use(undefined)
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      const busy = (
        await Promise.all(Object.values(agents).map(async (a) => ((await rests(a, 15_000)) ? [] : [a])))
      ).flat()
      const said = busy.map((a) => `${a.name} ${session(a)?.state}`)
      await Promise.all(busy.map(calm))
      expect(said, 'agents the test left busy').toEqual([])
      expect(refused).toEqual([])
    },
    { auto: true },
  ],
})

// paired gives the page a credential of its own on each computer, as pairing
// would have, before it first loads; what the page keeps after that it keeps.
export async function paired(page: Page, ...at: At[]): Promise<Credential[]> {
  const all = await Promise.all((at.length ? at : ['' as At]).map(credential))
  const saved = all.map((credential, i) => ({ name: at[i] ?? '', credential }))
  await page.addInitScript((s) => {
    if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
  }, saved)
  return all
}

// infoAs answers a read of what a computer is with what it says, as doc
// changes it: the instance it names stays.
export async function infoAs(route: Route, doc: Record<string, unknown>) {
  const res = await route.fetch()
  await route.fulfill({ response: res, json: { ...(await res.json()), ...doc } })
}

export const open = (page: Page, a: Agent) => page.goto(`/#/${a.at ? `${a.at}/` : ''}s/${a.session}`)

/** An agent's row in a list, whatever other rows say of it. */
export const row = (page: Page, a: Agent) => page.locator('li.row', { has: page.locator(`a[href$="s/${a.session}"]`) })

/** Opens an agent's session from its row. */
export const tap = (page: Page, a: Agent) => row(page, a).locator('.row-link').click()

/** Goes back, as the page's own back does. */
export const back = (page: Page) => page.getByRole('button', { name: 'Back', exact: true }).click()

/** The start sheet in the directory of an agent's session. */
export const startIn = (page: Page, a: Agent, at = '') =>
  page.goto(`/#/${at ? `${at}/` : ''}start/${encodeURIComponent(session(a)?.cwd ?? '')}`)

/** The directory the start sheet chose, which the person may change. */
export const picked = (page: Page) => page.getByRole('button', { name: /^Directory .*, change it$/ })

// placesAs answers a read of where agents may start with what the computer
// says, as change rewrites it, once until, if given, is done.
export async function placesAs(
  page: Page,
  change: (places: Record<string, unknown>) => Record<string, unknown>,
  until?: Promise<void>,
) {
  await page.route(
    (url) => url.pathname === '/v2/dirs' && !url.searchParams.has('dir'),
    async (route) => {
      await until
      const res = await route.fetch()
      const doc = await res.json()
      await route.fulfill({ response: res, json: { ...doc, places: change(doc.places) } })
    },
  )
}

/** A promise a test holds an answer on, and the function that lets it go. */
export function hold(): { held: Promise<void>; go: () => void } {
  let go = () => {}
  const held = new Promise<void>((r) => {
    go = r
  })
  return { held, go }
}

/** A device's row among those a computer admits, by the id tmag auth names it by. */
export const device = (list: Locator, id: string) => list.locator(`.device[data-id="${id}"]`)

// copies keeps what the page copies in the page, in place of the clipboard,
// which not every browser lets a test read.
export const copies = (page: Page) =>
  page.addInitScript(() => {
    const copied: string[] = []
    Object.assign(window, { copied })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    })
  })

/** What the page copied, as copies keeps it. */
export const copied = (page: Page) => page.evaluate(() => (window as unknown as { copied: string[] }).copied)

// quiet makes every computer's watch say it runs no session and shows only
// the panes given, and stay open, while every other request goes on.
export const quiet = (page: Page, panes: unknown[] = []) =>
  page.addInitScript((panes) => {
    const real = window.fetch.bind(window)
    window.fetch = (input, init) => {
      if (!String(input).includes('/v2/watch')) return real(input, init)
      const none = `id: 1\nevent: doc\ndata: ${JSON.stringify({ type: 'snapshot', seq: 1, sessions: [], panes })}\n\n`
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(none))
          init?.signal?.addEventListener('abort', () => c.error(init.signal?.reason))
        },
      })
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
    }
  }, panes)

// watchable lets a test end every computer's watch, and keep it from
// starting again until it lets it, while every other request goes on.
export async function watchable(page: Page) {
  await page.addInitScript(() => {
    const real = window.fetch.bind(window)
    let down = false
    let cut = new AbortController()
    addEventListener('watch-down', () => {
      down = true
      cut.abort()
    })
    addEventListener('watch-up', () => {
      down = false
      cut = new AbortController()
    })
    window.fetch = (input, init) => {
      if (!String(input).includes('/v2/watch')) return real(input, init)
      if (down) return Promise.reject(new TypeError('the watch is down'))
      // A signal of its own that either aborts, which their listeners keep
      // alive: WebKit lets a signal AbortSignal.any made be collected, and
      // the watch then never ends.
      const both = new AbortController()
      for (const s of [cut.signal, init?.signal]) s?.addEventListener('abort', () => both.abort(s.reason))
      return real(input, { ...init, signal: both.signal })
    }
  })
  return {
    down: () => page.evaluate(() => dispatchEvent(new Event('watch-down'))),
    up: () => page.evaluate(() => dispatchEvent(new Event('watch-up'))),
  }
}

/** Whether a finger anywhere on a finger's target, 44 px tall around a
 * control's middle, presses it, past what is drawn. */
export const fingered = (control: Locator) =>
  control.evaluate((e) => {
    const r = e.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    return [y - 21, y + 21].every((at) => e.contains(document.elementFromPoint(x, at)))
  })

/** The room between what a control holds and its edges, on each side. */
export const room = (control: Locator) =>
  control.evaluate((e) => {
    const r = e.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(e)
    const held = range.getBoundingClientRect()
    return {
      left: held.left - r.left,
      right: r.right - held.right,
      above: held.top - r.top,
      below: r.bottom - held.bottom,
    }
  })

export async function idle(a: Agent) {
  await expect.poll(() => session(a)?.state, { timeout: 15_000 }).toBe('idle')
}

// rests says whether an agent is idle, or comes to be within ms.
const rests = (a: Agent, ms: number) =>
  expect
    .poll(() => session(a)?.state, { timeout: ms })
    .toBe('idle')
    .then(
      () => true,
      () => false,
    )

// calm ends what an agent was left doing as the person would at its pane: a
// line other than "yes" refuses the dialog it shows, one at a time, and
// "/end" ends the turn it runs.
async function calm(a: Agent) {
  for (let i = 0; i < 3; i++) {
    tmuxOn(a.at, 'send-keys', '-t', `main:${a.name}`, '-l', '/end')
    tmuxOn(a.at, 'send-keys', '-t', `main:${a.name}`, 'Enter')
    if (await rests(a, 5_000)) return
  }
}

export async function prompt(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
}

// paragraphs is a reply of n paragraphs, each a few lines on a phone.
export const paragraphs = (n: number, name: string) =>
  Array.from(
    { length: n },
    (_, i) =>
      `${name}, paragraph ${i}: the parser reads each token once, keeps its offset, and says where a bracket was left open.`,
  ).join('\n\n')

// readUp scrolls what scrolls up to its top a little at a time, as a
// finger does, by less than a card folding into a line would take from the
// dock, and gives where it got to and the heights the dock had on the way.
export const readUp = (page: Page) =>
  page.locator('main.scroll').evaluate(async (e) => {
    e.dispatchEvent(new WheelEvent('wheel'))
    const dock = e.parentElement?.querySelector(':scope > .dock')
    const heights = new Set<number>()
    for (let i = 0; i < 600 && e.scrollTop > 0; i++) {
      e.scrollTop -= 80
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      heights.add(Math.round(dock?.getBoundingClientRect().height ?? 0))
    }
    return { top: e.scrollTop, heights: [...heights] }
  })

/** Whether what scrolls shows its end. */
export const atEnd = (page: Page) =>
  page.locator('main.scroll').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 2)

// runsAs answers a read of what a computer's sessions run with what change
// makes of each, given when tmag read them, read later by later ms.
export async function runsAs(
  page: Page,
  change: (s: Record<string, unknown>, at: number) => Record<string, unknown>,
  later = 0,
) {
  await page.route(
    (url) => url.pathname === '/v2/list' && url.searchParams.get('calls') === '1',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      const at = Date.parse(doc.at)
      await route.fulfill({
        response: res,
        json: {
          ...doc,
          at: new Date(at + later).toISOString(),
          sessions: doc.sessions.map((s: Record<string, unknown>) => change(s, at)),
        },
      })
    },
  )
}

export const ago = (at: number, ms: number) => new Date(at - ms).toISOString()

/** The inbox's address, with or without its hash. */
export const inbox = /\/(#\/)?$/

// The rows' addresses in the order the list shows them.
export const rowsListed = (page: Page) =>
  page.locator('li.row a.row-link').evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''))

/** The edges of an element's box. */
export const edgesOf = (el: Locator) =>
  el.evaluate((e) => {
    const r = e.getBoundingClientRect()
    return { left: r.left, right: r.right }
  })

/** Whether two edges stand on one line, within the half pixel layout rounds to. */
export const onLine = (a: { left: number; right: number }, b: { left: number; right: number }) =>
  Math.abs(a.left - b.left) < 0.5 && Math.abs(a.right - b.right) < 0.5

/** A page in a desktop's window, 1280 by 800, with a mouse, paired as `paired` pairs one, and its credential; the guard watches it too. */
export async function desktop(browser: Browser, ...at: At[]) {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 800 }, hasTouch: false })
  const page = await context.newPage()
  watch(page)
  const [mine] = await paired(page, ...at)
  return { context, page, mine }
}

/** A colour of the page's tokens, as the browser computes it. */
export const tint = (page: Page, token: string) =>
  page.evaluate((token) => {
    const probe = document.createElement('i')
    probe.style.backgroundColor = `var(${token})`
    document.body.append(probe)
    const c = getComputedStyle(probe).backgroundColor
    probe.remove()
    return c
  }, token)

// stalled answers a start with the 504 of an agent whose pane shows no
// session in time, as tmag gives it, once go is called.
export function stalled(page: Page, pane: { server: string; id: string }) {
  const { held, go } = hold()
  void page.route(
    (url) => url.pathname === '/v2/act',
    async (route) => {
      if (route.request().postDataJSON().verb !== 'start') return route.continue()
      await held
      await route.fulfill({
        status: 504,
        json: {
          schema: 'tmag/v2',
          error: {
            code: 'timeout',
            message: `the agent started in ${pane.id}, which shows no session tmag can prove yet`,
          },
          pane,
        },
      })
    },
  )
  return go
}

// startFailed answers a start with an agent that started and a prompt that
// then failed with error.
export function startFailed(page: Page, status: number, error: { code: string; message: string }) {
  return page.route(
    (url) => url.pathname === '/v2/act',
    (route) =>
      route.fulfill({ status, json: { schema: 'tmag/v2', error, started: { id: api.session, agent: 'claude' } } }),
  )
}

// silent starts Claude Code with no hooks in a directory of its own, as an
// agent that shows a dialog before its first hook: tmag finds its pane, and
// no session in it. stop closes its window, once.
export async function silent(name: string) {
  const d = process.env.TMAG_E2E_DIR ?? ''
  mkdirSync(join(d, 'work', name), { recursive: true })
  const dir = realpathSync(join(d, 'work', name))
  tmux('new-window', '-d', '-n', name, '-c', dir, join(d, 'bin', 'claude'))
  const listed = () => JSON.parse(person('tmag list --json')).panes.find((p: { cwd?: string }) => p.cwd === dir)
  await expect.poll(() => listed()?.id ?? '').not.toBe('')
  const { server, id } = listed()
  let open = true
  return {
    dir,
    pane: { server, id } as { server: string; id: string },
    // It goes with its directory, which no other test lists.
    stop() {
      if (open) tmux('kill-window', '-t', `main:${name}`)
      open = false
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

// repository makes an agent's directory a repository whose one commit, on
// branch, parse.go changes in the work tree, for as long as run runs; then
// it leaves the directory as it found it.
export async function repository(
  a: Agent,
  run: (dir: string, git: (...args: string[]) => void) => Promise<void>,
  branch = 'main',
) {
  const dir = session(a)?.cwd ?? ''
  const found = new Set(readdirSync(dir))
  const git = (...args: string[]) => {
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  }
  try {
    git('init', '-q', '-b', branch)
    writeFileSync(join(dir, '.gitignore'), 'out\n*.jsonl\n')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    writeFileSync(join(dir, 'parse.go'), 'package parse\n\nfunc Parse() {}\n')
    await run(dir, git)
  } finally {
    for (const name of readdirSync(dir)) if (!found.has(name)) rmSync(join(dir, name), { recursive: true, force: true })
  }
}

// another starts one more fake Claude Code, with its hooks and keys, or as
// fake changes its environment, for a test that ends it, in a directory of
// its own, which goes with it, or in one the test names and keeps.
export async function another(name: string, session: string, fake: Record<string, string> = {}, at?: string) {
  const d = process.env.TMAG_E2E_DIR ?? ''
  // A directory of its own, which goes with it, or one the test keeps,
  // which its output stays out of.
  const dir = at ?? join(d, 'work', name)
  const out = at ? join(d, 'work', `${name}.out`) : join(dir, 'out')
  mkdirSync(dir, { recursive: true })
  writeFileSync(out, '')
  const vars = {
    TMAG_BIN: join(d, 'bin', 'tmag'),
    FAKE_SESSION: session,
    FAKE_HOOKS: '1',
    FAKE_KEYS: '1',
    FAKE_OUT: out,
    ...fake,
  }
  tmux(
    'new-window',
    '-d',
    '-n',
    name,
    '-c',
    dir,
    ...Object.entries(vars).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    join(d, 'bin', 'claude'),
  )
  const state = () =>
    JSON.parse(person('tmag list --json')).sessions.find((s: { id: string }) => s.id === session)?.state
  await expect.poll(state, { timeout: 15_000 }).toBe('idle')
  return {
    state,
    stop() {
      try {
        tmux('kill-window', '-t', `main:${name}`)
      } catch {}
      rmSync(at ? out : dir, { recursive: true, force: true })
    },
  }
}

// notices are what holds for the whole page, where the person can reach
// them: under the list's head beside it, in the head of the page a phone
// shows; not in one it leaves, nor under a sheet.
export const notices = (page: Page) => page.locator('.notice:not([inert] *)')

// silence is what the page says of a computer that does not answer, in
// any words it has for it.
export const silence = /does not answer|has not answered/

// long is a reply of more than 16 KiB, a line at a time, whose last line
// says it is the end.
export const long = (name: string) =>
  `${Array.from({ length: 1200 }, (_, i) => `${name}, line ${i}`).join('\n')}\n\nThe end of ${name}.`

// shownAt is how far down the window a line of text in an element shows.
export const shownAt = (in_: Locator, text: string) =>
  in_.evaluate((e, text) => {
    const lines = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
    for (let n = lines.nextNode(); n; n = lines.nextNode()) {
      const at = n.textContent?.indexOf(text) ?? -1
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(n, at)
      range.setEnd(n, at + text.length)
      return range.getClientRects()[0]?.top ?? Number.NaN
    }
    return Number.NaN
  }, text)

export interface Seen {
  height: number
  inert: boolean
  names: string[]
  pages: number[]
  x: number
}

// seen waits in the page for the first frame selector matches, and gives
// what it was some 60 ms later, or on the last frame it showed if it went
// sooner: its height, the heights of the pages in it, how far it had moved
// across, the animations it and what it holds played on any of those
// frames, however few the browser drew (a keyframes' name, or the property
// a transition moves), and whether it took any press. It is what moves,
// which shows only as it does. What starts to move while it matches counts
// too as it starts: a transition a slow frame ran through whole has left
// its animations by the next frame drawn.
export const seen = (page: Page, selector: string) =>
  page.evaluate(
    (selector) =>
      new Promise<Seen>((resolve) => {
        let from = 0
        let last: Seen | undefined
        const names = new Set<string>()
        const starts = (a: Event) => {
          if (!document.querySelector(selector)?.contains(a.target as Node)) return
          names.add(a instanceof TransitionEvent ? a.propertyName : (a as AnimationEvent).animationName)
        }
        document.addEventListener('transitionrun', starts, true)
        document.addEventListener('animationstart', starts, true)
        const done = (s: Seen) => {
          document.removeEventListener('transitionrun', starts, true)
          document.removeEventListener('animationstart', starts, true)
          resolve({ ...s, names: [...names] })
        }
        const look = (now: number) => {
          const e = document.querySelector<HTMLElement>(selector)
          if (!e && last) return done(last)
          if (e) {
            from ||= now
            const r = e.getBoundingClientRect()
            for (const a of e.getAnimations({ subtree: true }))
              names.add((a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? '')
            last = {
              height: r.height,
              inert: e.inert,
              names: [...names],
              pages: [...e.querySelectorAll('.p-page')].map((p) => p.getBoundingClientRect().height),
              x: r.left,
            }
            if (now - from >= 60) return done(last)
          }
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }),
    selector,
  )

// paused holds in the page, from now on, what each element selector matches
// plays, it and what it holds, from the frame it begins, until what it
// gives lets it all play on: a screen that leaves stays drawn, leaving, for
// as long as the test acts on what happens meanwhile, however slow the
// browser is.
export async function paused(page: Page, selector: string): Promise<() => Promise<void>> {
  const release = await page.evaluateHandle((selector) => {
    const held = new Set<Animation>()
    const watch = new MutationObserver(() => {
      for (const e of document.querySelectorAll(selector))
        for (const a of e.getAnimations({ subtree: true })) {
          if (held.has(a)) continue
          a.pause()
          held.add(a)
        }
    })
    watch.observe(document.body, { subtree: true, childList: true, attributeFilter: ['class'] })
    return () => {
      watch.disconnect()
      for (const a of held) a.play()
    }
  }, selector)
  return () => release.evaluate((go) => go())
}

/** Waits for a sheet to have risen, or come in, whole: what is pressed where it shows then is what the person sees there. */
export const settled = (page: Page) =>
  page
    .locator('.ov')
    .evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => undefined))
