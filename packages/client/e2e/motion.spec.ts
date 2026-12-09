import { expect, type Page } from '@playwright/test'
import { api, copies, desktop, open, paired, row, startIn, tap, test, tint } from './helpers'
import { addTurn } from './world'

// How what the person touches moves: as it is pressed, and from what they
// did to what became of it, a page that comes, a sheet or a menu that goes,
// a control that works on it or says it is done.

/** The start sheet, a dialog over the page that showed. */
const sheet = (page: Page) => page.getByRole('dialog', { name: /^(Start|Resume) an agent$/ })

interface Seen {
  height: number
  inert: boolean
  names: string[]
  pages: number[]
  x: number
}

// seen waits in the page for the first frame selector matches, and gives
// what it was some 60 ms later, or on the last frame it showed if it went
// sooner: its height, the heights of the pages in it, how far it had moved
// across, the animations it and what it holds played, and whether it took
// any press. It is what moves, which shows only as it does.
const seen = (page: Page, selector: string) =>
  page.evaluate(
    (selector) =>
      new Promise<Seen>((done) => {
        let from = 0
        let last: Seen | undefined
        const look = (now: number) => {
          const e = document.querySelector<HTMLElement>(selector)
          if (!e && last) return done(last)
          if (e) {
            from ||= now
            const r = e.getBoundingClientRect()
            last = {
              height: r.height,
              inert: e.inert,
              names: e.getAnimations({ subtree: true }).map((a) => (a as CSSAnimation).animationName ?? ''),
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

// rests unfolds the sessions that rest, which the list folds at first,
// and gives the way to read how far its chevron turned.
async function rests(page: Page) {
  const fold = page.getByRole('region', { name: 'Idle' }).getByRole('heading').getByRole('button')
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  return () => fold.locator('svg.i').evaluate((e) => getComputedStyle(e).rotate)
}

// settled waits for a sheet to have risen, or come in, whole: what is
// pressed where it shows then is what the person sees there.
const settled = (page: Page) =>
  page
    .locator('.ov')
    .evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => undefined))

/** How tall the screen the pages fill is. */
const screen = (page: Page) => page.locator('.p-root').evaluate((e) => e.getBoundingClientRect().height)

test('slides a page in whole, as tall as the screen, as the person goes on to it, and out whole as they go back', async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  // The chevron of what unfolds turns to point at what it shows.
  await expect.poll(await rests(page)).toBe('90deg')
  await expect(row(page, api)).toBeVisible()
  const tall = await screen(page)
  const coming = seen(page, '.p-layer.in-push')
  const leaving = seen(page, '.p-layer.out-push')
  await tap(page, api)
  for (const layer of [await coming, await leaving]) {
    expect(layer.height).toBe(tall)
    expect(layer.pages).toEqual([tall])
  }
  // Mid-move, the page that comes is on its way across the screen, and
  // drawn: no blank screen it then snaps over.
  expect((await coming).x).toBeGreaterThan(0)
  await expect(page).toHaveURL(new RegExp(`s/${api.session}$`))
  const under = seen(page, '.p-layer.in-pop')
  const back = seen(page, '.p-layer.out-pop')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  for (const layer of [await under, await back]) {
    expect(layer.height).toBe(tall)
    expect(layer.pages).toEqual([tall])
  }
  await expect(row(page, api)).toBeVisible()
})

test('lets a sheet go the way it came, taking no press as it goes: down off a phone, and back where it showed beside a list', async ({
  page,
  browser,
}) => {
  await paired(page)
  await startIn(page, api)
  await expect(sheet(page)).toBeVisible()
  const going = seen(page, '.ov.out')
  await page.keyboard.press('Escape')
  const phone = await going
  expect(phone.names).toEqual(expect.arrayContaining(['fade-out', 'sheet-out-p']))
  expect(phone.inert).toBe(true)
  await expect(page.locator('.ov')).toHaveCount(0)

  const { context, page: wide } = await desktop(browser)
  await startIn(wide, api)
  await expect(sheet(wide)).toBeVisible()
  const there = seen(wide, '.ov.out')
  await wide.getByRole('button', { name: 'Close', exact: true }).click()
  expect((await there).names).toEqual(expect.arrayContaining(['fade-out', 'sheet-out-d']))
  await expect(wide.locator('.ov')).toHaveCount(0)
  await context.close()
})

test("follows a finger that takes a phone's sheet down by its head, springs back short of a third, and closes past it", async ({
  page,
}) => {
  await paired(page)
  await startIn(page, api)
  await expect(sheet(page)).toBeVisible()
  await settled(page)
  const box = page.locator('.ov .sheet')
  const grab = await page.locator('.ov .grabber').boundingBox()
  if (!grab) throw new Error('the sheet has no grabber')
  const x = grab.x + grab.width / 2
  const y = grab.y + grab.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 20, { steps: 5 })
  // It follows the finger.
  await expect.poll(() => box.evaluate((e) => e.style.transform)).toBe('translateY(20px)')
  await page.mouse.up()
  // Let go short of a third of its height, and too short to be a flick, it
  // springs back.
  await expect(box).toHaveClass(/\bis-settling\b/)
  await expect.poll(() => box.evaluate((e) => e.style.transform)).toBe('')
  await settled(page)
  const height = await box.evaluate((e: HTMLElement) => e.offsetHeight)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + height / 2, { steps: 12 })
  const going = seen(page, '.ov.out')
  await page.mouse.up()
  expect((await going).names).toContain('sheet-out-p')
  await expect(page.locator('.ov')).toHaveCount(0)
})

test('grows a menu out of the control that opened it, which shows it is open, and takes it back into it', async ({
  page,
}) => {
  await paired(page)
  await startIn(page, api)
  await expect(sheet(page)).toBeVisible()
  await settled(page)
  const token = page.getByRole('button', { name: /^Agent\b/ })
  const looks = () =>
    token.evaluate((e) => {
      const s = getComputedStyle(e)
      return `${s.backgroundColor} ${s.boxShadow}`
    })
  const closed = await looks()
  const opening = seen(page, '.pop')
  await token.click()
  const menu = await opening
  expect(menu.names.some((n) => n.startsWith('pop-in'))).toBe(true)
  await expect(token).toHaveAttribute('aria-expanded', 'true')
  expect(await looks()).not.toBe(closed)
  const closing = seen(page, '.pop.out')
  await page.keyboard.press('Escape')
  const shut = await closing
  expect(shut.names).toContain('pop-out')
  expect(shut.inert).toBe(true)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(sheet(page)).toBeVisible()
})

test('presses what it is pressed, at once, and lets it go eased', async ({ browser }) => {
  const { context, page } = await desktop(browser)
  await page.goto('/')
  const plus = page.locator('.d-list-head').getByRole('button', { name: 'Start an agent' })
  await expect(plus).toBeVisible()
  const looks = () =>
    plus.evaluate((e) => {
      const s = getComputedStyle(e)
      return { duration: s.transitionDuration.split(',')[0], scale: s.transform, background: s.backgroundColor }
    })
  const box = await plus.boundingBox()
  if (!box) throw new Error('no Start an agent')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  const pressed = await looks()
  expect(pressed.duration).toBe('0s')
  expect(pressed.scale).toMatch(/^matrix\(0\.94, 0, 0, 0\.94,/)
  expect(pressed.background).toBe(await tint(page, '--row-sel'))
  // Away from it, the press lets go, eased, without choosing it.
  await page.mouse.move(box.x - 40, box.y + box.height / 2)
  await page.mouse.up()
  expect((await looks()).duration).not.toBe('0s')
  await expect.poll(async () => (await looks()).scale).toBe('none')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await context.close()
})

test('keeps a control that works on what it was asked whole, turning, until it is done', async ({ page }) => {
  await paired(page)
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  await page.route(
    (url) => url.pathname === '/v2/act',
    async (route) => {
      if (route.request().postDataJSON().verb !== 'start') return route.continue()
      await held
      await route.fulfill({
        status: 409,
        json: { schema: 'tmag/v2', error: { code: 'refused', message: 'held by the test' } },
      })
    },
  )
  await startIn(page, api)
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const busy = page.getByRole('button', { name: 'Starting…' })
  await expect(busy).toHaveAttribute('aria-busy', 'true')
  await expect(busy).toBeDisabled()
  expect(await busy.evaluate((e) => getComputedStyle(e).opacity)).toBe('1')
  await expect(busy.locator('.spin')).toBeVisible()
  release()
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible()
})

test('says Copied on the control the person copied with, for a moment, and what went wrong in the colour of a failure', async ({
  page,
}, info) => {
  await copies(page)
  await paired(page)
  const id = `m-copy-${info.project.name}-${Date.now()}`
  addTurn(api, { id, prompt: 'Show the command.', reply: 'Run this:\n\n```sh\ngo vet ./...\n```' })
  await open(page, api)
  const copy = page.getByRole('button', { name: 'Copy the reply' }).last()
  // What shows of it, as a person reads it.
  const reads = { useInnerText: true }
  await expect(copy).toHaveText('Copy', reads)
  await copy.click()
  await expect(copy).toHaveClass(/\bis-copied\b/)
  await expect(copy).toHaveText('Copied', reads)
  await expect(page.locator('.toast')).toHaveText('Copied')
  // A moment later it says Copy again.
  await expect(copy).toHaveText('Copy', { ...reads, timeout: 3_000 })
  const block = page.locator('.reply').last().locator('figure.code [data-copy]')
  await block.click()
  await expect(block).toHaveClass(/\bis-copied\b/)
  await expect(block.locator('span.cp-done')).toBeVisible()
  await expect(block.locator('span.cp-ready')).toBeHidden()

  // Where the browser refuses, the control says nothing it did not do, and
  // the page says so in the colour of what failed, until dismissed.
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('refused')) },
    }),
  )
  await expect(copy).toHaveText('Copy', { ...reads, timeout: 3_000 })
  await copy.click()
  const toast = page.locator('.toast.is-error')
  await expect(toast).toHaveText(/did not let the page copy it/)
  await expect(copy).not.toHaveClass(/\bis-copied\b/)
  expect(await toast.locator('.i').evaluate((e) => getComputedStyle(e).color)).toBe(await tint(page, '--failed'))
  const leaving = seen(page, '.toast.out')
  await toast.getByRole('button', { name: 'Dismiss' }).click()
  expect((await leaving).names).toContain('toast-out')
  await expect(page.locator('.toast')).toHaveCount(0)
})

test('moves nothing where the person asks for less motion, and still goes where it goes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await paired(page)
  await page.goto('/')
  await expect.poll(await rests(page)).toBe('90deg')
  await expect(row(page, api)).toBeVisible()
  const still = () =>
    page.evaluate(() => document.getAnimations().every((a) => Number(a.effect?.getComputedTiming().duration ?? 0) <= 1))
  await tap(page, api)
  await expect(page).toHaveURL(new RegExp(`s/${api.session}$`))
  expect(await still()).toBe(true)
  await startIn(page, api)
  await expect(sheet(page)).toBeVisible()
  expect(await still()).toBe(true)
  await page.keyboard.press('Escape')
  expect(await still()).toBe(true)
  await expect(page.locator('.ov')).toHaveCount(0)
})
