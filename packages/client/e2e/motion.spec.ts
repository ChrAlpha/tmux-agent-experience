import { expect, type Page } from '@playwright/test'
import { api, copies, desktop, open, paired, row, seen, settled, startIn, tap, test, tint } from './helpers'
import { addTurn, serves } from './world'

// The little that moves, and only as the person moves it: a page they go
// on to or back from, a sheet that comes and goes, a menu that grows out
// of its control and is gone at once, a fold they open or close and turn
// back, a control as it is pressed, works or says it is done.

/** The start sheet, a dialog over the page that showed. */
const sheet = (page: Page) => page.getByRole('dialog', { name: /^(Start|Resume) an agent$/ })

// rests unfolds the sessions that rest, which the list folds at first,
// and gives the way to read how far its chevron turned.
async function rests(page: Page) {
  const fold = page.getByRole('region', { name: 'Idle' }).getByRole('heading').getByRole('button')
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  return () => fold.locator('svg.i').evaluate((e) => getComputedStyle(e).rotate)
}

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
  // As they move, both pages are drawn whole: no blank screen the page
  // that comes then snaps over.
  for (const [layer, move] of [
    [await coming, 'page-push-in'],
    [await leaving, 'page-push-out'],
  ] as const) {
    expect(layer.names).toContain(move)
    expect(layer.height).toBe(tall)
    expect(layer.pages).toEqual([tall])
  }
  await expect(page).toHaveURL(new RegExp(`s/${api.session}$`))
  const under = seen(page, '.p-layer.in-pop')
  const back = seen(page, '.p-layer.out-pop')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  for (const [layer, move] of [
    [await under, 'page-pop-under'],
    [await back, 'page-pop-out'],
  ] as const) {
    expect(layer.names).toContain(move)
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
  await settled(page)
  const going = seen(page, '.ov.out')
  await page.keyboard.press('Escape')
  const phone = await going
  // Its scrim fades as the sheet goes down.
  expect(phone.names).toEqual(expect.arrayContaining(['opacity', 'transform']))
  expect(phone.inert).toBe(true)
  await expect(page.locator('.ov')).toHaveCount(0)

  const { context, page: wide } = await desktop(browser)
  await startIn(wide, api)
  await expect(sheet(wide)).toBeVisible()
  await settled(wide)
  const there = seen(wide, '.ov.out')
  await wide.getByRole('button', { name: 'Close', exact: true }).click()
  expect((await there).names).toEqual(expect.arrayContaining(['opacity', 'transform']))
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
  // It goes on down from where the finger left it.
  const gone = await going
  expect(gone.names).toContain('transform')
  await expect(page.locator('.ov')).toHaveCount(0)
})

test('grows a menu out of the control that opened it, beside it in the top layer, and closes it at once without the sheet under it', async ({
  page,
}) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  await startIn(page, api)
  await expect(sheet(page)).toBeVisible()
  await settled(page)
  const token = page.getByRole('button', { name: /^Agent\b/ })
  const menu = page.getByRole('menu')
  const looks = () =>
    token.evaluate((e) => {
      const s = getComputedStyle(e)
      return `${s.backgroundColor} ${s.boxShadow}`
    })
  const closed = await looks()
  const opening = seen(page, '.pop:popover-open')
  await token.click()
  expect((await opening).names).toEqual(expect.arrayContaining(['opacity', 'transform']))
  await expect(menu).toBeVisible()
  await expect(token).toHaveAttribute('aria-expanded', 'true')
  expect(await looks()).not.toBe(closed)
  // Its first choice takes the focus; it sits under its control, over
  // everything in the top layer.
  await expect(menu.getByRole('menuitemradio').first()).toBeFocused()
  const [at, under] = await Promise.all([token.boundingBox(), menu.boundingBox()])
  if (!at || !under) throw new Error('no token or menu')
  expect(Math.round(under.y - (at.y + at.height))).toBe(6)
  expect(Math.round(under.x)).toBe(Math.round(at.x))
  expect(await menu.evaluate((e) => e.matches(':popover-open'))).toBe(true)
  // Escape closes it at once, back on its control, and the sheet stays.
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  const pop = page.locator(`[id="${await token.getAttribute('popovertarget')}"]`)
  expect(await pop.evaluate((e) => e.getAnimations().length)).toBe(0)
  await expect(token).toHaveAttribute('aria-expanded', 'false')
  await expect(token).toBeFocused()
  await expect(sheet(page)).toBeVisible()
  // Its control closes it as it opened it, and a press outside it too.
  await token.click()
  await expect(menu).toBeVisible()
  await token.click()
  await expect(menu).toBeHidden()
  await token.click()
  await expect(menu).toBeVisible()
  await sheet(page).getByRole('heading').click()
  await expect(menu).toBeHidden()
  await expect(sheet(page)).toBeVisible()
  // A choice the focus went to as it opened, before it showed, keeps it.
  const kept = await token.evaluate(async (e) => {
    ;(e as HTMLElement).click()
    await Promise.resolve()
    const items = [...document.querySelectorAll<HTMLElement>('.pop:popover-open [role^=menuitem]')]
    items.at(-1)?.focus()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    return items.length > 1 && document.activeElement === items.at(-1)
  })
  expect(kept).toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  // Escape as it opens, the focus still on its control, closes it and not
  // the sheet.
  const shut = await token.evaluate(async (e) => {
    ;(e as HTMLElement).click()
    await Promise.resolve()
    const opened = !!document.querySelector('.pop:popover-open')
    e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    return opened && !document.querySelector('.pop:popover-open')
  })
  expect(shut).toBe(true)
  await expect(token).toHaveAttribute('aria-expanded', 'false')
  await expect(sheet(page)).toBeVisible()
  await expect(page.locator('.ov.out')).toHaveCount(0)
  // Escape with the focus gone on past its choices, it still open, closes
  // it and not the sheet.
  await token.click()
  await expect(menu).toBeVisible()
  const within = () =>
    pop.evaluate((e) => e.contains(document.activeElement) || e.previousElementSibling === document.activeElement)
  for (let i = 0; i < 12 && (await within()); i++) await page.keyboard.press('Tab')
  expect(await within()).toBe(false)
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(sheet(page)).toBeVisible()
  await expect(page.locator('.ov.out')).toHaveCount(0)
})

test("keeps each of a sentence's menus inside the window, wherever its word sits", async ({ page }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
  await paired(page)
  await startIn(page, api)
  await expect(sheet(page)).toBeVisible()
  await settled(page)
  const width = page.viewportSize()?.width ?? 0
  const tokens = sheet(page).locator('button.tok[popovertarget]:not(:disabled)')
  const n = await tokens.count()
  expect(n).toBeGreaterThan(1)
  for (let i = 0; i < n; i++) {
    const token = tokens.nth(i)
    await token.click()
    const shown = page.locator('.pop:popover-open')
    await expect(shown).toHaveCount(1)
    const box = await shown.boundingBox()
    if (!box) throw new Error('no menu')
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    await page.keyboard.press('Escape')
    await expect(shown).toHaveCount(0)
  }
})

test('opens and closes a fold the person presses, turning it back from where it is, and cuts nothing once it is still', async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  const head = page.getByRole('region', { name: 'Idle' }).getByRole('heading').getByRole('button')
  const fold = page.locator('section[aria-label="Idle"] .fold')
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  const opening = seen(page, 'section[aria-label="Idle"] .fold')
  await head.click()
  expect((await opening).names).toContain('grid-template-rows')
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await expect
    .poll(() =>
      fold.evaluate((e) => e.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length),
    )
    .toBe(0)
  expect(await fold.locator('> .fold-in').evaluate((e) => getComputedStyle(e).clipPath)).toBe('none')
  const tall = await fold.evaluate((e) => e.getBoundingClientRect().height)
  expect(tall).toBeGreaterThan(0)
  // Closed, and opened again on its way, it grows back from where it was,
  // never from nothing. Its moves are slowed here to see it on its way
  // however few frames a browser draws.
  await page.locator('section[aria-label="Idle"]').evaluate((e) => e.style.setProperty('--d-2', '3s'))
  await head.click()
  await expect(fold).toHaveClass(/\bout\b/)
  await page.waitForTimeout(400)
  const was = await fold.evaluate((e) => e.getBoundingClientRect().height)
  expect(was).toBeGreaterThan(0)
  expect(was).toBeLessThan(tall)
  const back = await page.evaluate(
    (selector) =>
      new Promise<{ height: number; out: boolean }>((done) => {
        document.querySelector<HTMLButtonElement>(`${selector} .sec-t`)?.click()
        requestAnimationFrame(() => {
          const e = document.querySelector(`${selector} .fold`)
          done({ height: e?.getBoundingClientRect().height ?? -1, out: !!e?.classList.contains('out') })
        })
      }),
    'section[aria-label="Idle"]',
  )
  expect(back.out).toBe(false)
  expect(back.height).toBeGreaterThan(was / 2)
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await page.locator('section[aria-label="Idle"]').evaluate((e) => e.style.removeProperty('--d-2'))
  await expect.poll(() => fold.evaluate((e) => Math.round(e.getBoundingClientRect().height))).toBe(Math.round(tall))
})

test('presses what it is pressed, at once, and lets it go eased', async ({ browser }) => {
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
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
  test.skip(!serves('start'), 'tmag starts agents after 0.7.0')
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
  // Start shows whole once the sheet knows what it starts, and is pressed
  // then.
  const start = page.getByRole('button', { name: 'Start', exact: true })
  await expect(start).toBeEnabled()
  await start.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)))
  await start.click()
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
  expect((await leaving).names).toEqual(expect.arrayContaining(['opacity', 'transform']))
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
