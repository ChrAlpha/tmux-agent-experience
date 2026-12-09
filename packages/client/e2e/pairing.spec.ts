import { expect, type Locator, type Page } from '@playwright/test'
import type { Credential } from '../src/contract'
import {
  api,
  back,
  copied,
  copies,
  desktop,
  device,
  docs,
  edgesOf,
  hold,
  inbox,
  infoAs,
  notices,
  onLine,
  open,
  ops,
  paired,
  paused,
  prompt,
  row,
  seen,
  silence,
  tap,
  test,
  tint,
  web,
} from './helpers'
import {
  type Agent,
  admitted,
  credential,
  credentialBy,
  origin,
  pairingCode,
  person,
  port,
  said,
  serves,
  startServe,
  stopServe,
} from './world'

// Each test pairs anew, so tests run alone, and one after another: they
// share the agents.
test.describe.configure({ mode: 'serial' })

// sheet opens the computers' sheet as the person does: from the computers
// on the status line beside a list, from the Now page's head on a phone.
async function sheet(page: Page): Promise<Locator> {
  const desk = await page.evaluate(() => document.documentElement.dataset.layout === 'desktop')
  await (desk ? page.getByTitle('Computers') : page.getByRole('link', { name: /^Computers\b/ })).click()
  const it = page.getByRole('dialog', { name: 'Computers' })
  await expect(it).toBeVisible()
  return it
}

/** A computer's row in the computers' sheet, by the name the page reaches it at. */
const machine = (sheet: Locator, name = '') => sheet.locator(`.comp[data-name="${name}"]`)

/** Who a computer admits, in the computers' sheet: its devices, or this device's credential there. */
const access = (sheet: Locator, name = '') => sheet.locator(`.access[data-name="${name}"]`)

/** What the computers' sheet says of this device: its label among those a computer admits. */
const mine = (scope: Locator) =>
  scope
    .locator('.device, .this-device')
    .filter({ has: scope.page().locator('.pill', { hasText: 'this device' }) })
    .locator('.label')

/** The confirmation open in a row of the sheet, and what it says. */
const ask = (scope: Locator) => scope.locator('.crow-ask')
const asked = (scope: Locator) => ask(scope).locator('.crow-ask-t')

/** What the page says over the sheet: in its toast on a phone, on the status line beside a list. */
const told = (sheet: Locator) =>
  sheet.locator('.toast-t').or(sheet.page().locator('.statusline .sl-msg > span[aria-hidden]'))

// unfold shows the sessions that rest, which the Now list folds under a
// count until the person shows them.
async function unfold(page: Page) {
  const idle = page.getByRole('region', { name: 'Idle', exact: true })
  await expect(idle).toBeVisible()
  const fold = idle.getByRole('button', { expanded: false })
  if (await fold.count()) await fold.click()
  await expect(idle.getByRole('button', { expanded: true })).toBeVisible()
}

/** Says the page shows an agent's session, at its address, with its message box. */
async function opened(page: Page, a: Agent) {
  await expect(page).toHaveURL(new RegExp(`#/${a.at ? `${a.at}/` : ''}s/${a.session}$`))
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
}

/** How many computers the page keeps. */
const kept = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]').length as number)

const wrong = 'That code is wrong, used or expired: get another. If another computer made it, name that computer.'
const noLonger = 'The computer no longer accepts this device: its credential was revoked or expired.'
const twin =
  'That is localhost, which the page already works with. If its devices under Computers still list the credential just made, '

/** Where the computers' sheet adds one: the way to, and the form it unfolds into. */
const toAdd = '.cs .sh-sec + .cpart > .adds'

// unrevoked holds the page's revocation of a credential it made at another
// address of the computer that serves it, and gives what lets it fail.
async function unrevoked(page: Page): Promise<() => void> {
  const revoked = hold()
  await page.route(
    (url) => url.pathname === '/again/v2/credentials/revoke',
    async (route) => {
      await revoked.held
      await route.fulfill({
        status: 503,
        json: { schema: 'tmag/http/v2', error: { code: 'authorization_unavailable', message: 'not now' } },
      })
    },
  )
  return revoked.go
}

// pairsAgain pairs the computer that serves the page again, as /again/, in
// the form scope holds, until the page revokes the credential it made there.
async function pairsAgain(page: Page, scope: Locator) {
  await scope.getByRole('textbox', { name: 'Name' }).fill('again')
  await scope.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  const revoking = page.waitForRequest((r) => new URL(r.url()).pathname === '/again/v2/credentials/revoke')
  await scope.getByRole('button', { name: 'Pair', exact: true }).click()
  await revoking
}

test('pairs with a code and opens the session it was sent to', async ({ page }) => {
  await open(page, api)
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Code' }).fill('WRONGCODE')
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.getByRole('alert')).toHaveText(wrong)

  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode().toLowerCase())
  await page.getByRole('button', { name: 'Pair' }).click()
  await opened(page, api)
  await back(page)
  await unfold(page)
  for (const a of [api, web, docs]) await expect(row(page, a)).toBeVisible()
  await expect(mine(await sheet(page))).toHaveText('e2e')
  // Its icons are its own.
  for (const icon of ['/favicon.svg', '/apple-touch-icon.png']) expect((await page.request.get(icon)).ok()).toBe(true)
})

test('says why a first pairing failed after the address changed meanwhile, and pairs again', async ({ page }) => {
  let go = () => {}
  const held = new Promise<void>((r) => {
    go = r
  })
  await page.route(
    (url) => url.pathname === '/v2/pair',
    async (route) => {
      await held
      await route.continue()
    },
  )
  await open(page, api)
  await page.getByRole('textbox', { name: 'Code' }).fill('WRONGCODE')
  await page.getByRole('button', { name: 'Pair' }).click()
  await page.goto('/#/')
  go()
  await expect(page.getByRole('alert')).toHaveText(wrong)
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(mine(await sheet(page))).toHaveText('e2e')
})

test('forgets the device without reading on after it', async ({ page }, info) => {
  const [c] = await paired(page)
  await open(page, docs)
  await opened(page, docs)
  // The turn ends with its reply unwritten, so the page means to read it again.
  const text = `a task to leave on ${info.project.name}`
  let unwritten = false
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('turns'),
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      const last = doc.turns?.at(-1)
      if (last?.reply === `answered: ${text}`) {
        last.reply = ''
        unwritten = true
      }
      await route.fulfill({ response: res, json: doc })
    },
  )
  await prompt(page, text)
  await expect.poll(() => unwritten, { timeout: 15_000 }).toBe(true)
  // A device this one paired goes with it, where the computer manages its
  // credentials over HTTP; another leaves them to the terminal.
  const tablet = serves('credentials') && c ? await credentialBy(c, 'tablet') : undefined
  await back(page)
  const it = await sheet(page)
  await machine(it).getByRole('button', { name: 'Forget localhost' }).click()
  await expect(asked(machine(it))).toContainText(
    tablet ? 'which stops admitting this device, and the devices it paired: tablet.' : 'tmag auth revoke',
  )
  await ask(machine(it)).getByRole('button', { name: 'Forget', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  if (tablet) {
    expect(admitted()).not.toContain(c?.id)
    expect(admitted()).not.toContain(tablet.id)
  }
  // Nothing read after it says the computer refused this device.
  await page.waitForTimeout(3500)
  await expect(page.locator('.notice, .callout')).toHaveCount(0)
})

test('pairs another device from the page, and revokes it with the devices it paired', async ({ page, browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const [c] = await paired(page)
  await page.goto('/')
  const it = await sheet(page)
  const devices = access(it)
  await expect(devices.locator('.device').first()).toContainText('this device')
  // The ids tmag auth names the devices by are under them, once the person
  // asks for them, and in no row.
  await expect(devices.locator('.device').first()).not.toContainText(c?.id ?? '-')
  const ids = devices.locator('.ids')
  const disclose = ids.getByRole('button', { name: 'Ids for tmag auth' })
  await expect(ids.locator('dl')).toBeHidden()
  await expect(disclose).toHaveAttribute('aria-expanded', 'false')
  // Its chevron follows its words closely, and turns as they show what
  // they name: at once where the person asks for less motion.
  const chevron = disclose.locator('svg.i')
  const after = await disclose.evaluate(
    (e) =>
      (e.querySelector('svg.i')?.getBoundingClientRect().left ?? 0) -
      (e.querySelector('span')?.getBoundingClientRect().right ?? 0),
  )
  expect(after).toBeGreaterThanOrEqual(2)
  expect(after).toBeLessThanOrEqual(8)
  const turn = () => chevron.evaluate((e) => getComputedStyle(e).rotate)
  expect(await turn()).toBe('none')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await chevron.evaluate((e) => Number.parseFloat(getComputedStyle(e).transitionDuration))).toBeLessThan(0.01)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await disclose.click()
  await expect(disclose).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(turn).toBe('180deg')
  const own = ids.locator('.id-row').first()
  await expect(own.locator('dt')).toHaveText('e2e · this device')
  await expect(own.locator('dd')).toHaveText(c?.id ?? '')
  await disclose.click()
  await expect(ids.locator('dl')).toBeHidden()
  // A device of the same name paired through this one elsewhere, which the
  // list does not show yet, is not the one a code made now is for.
  const earlier = c && (await credentialBy(c, 'tablet'))
  await devices.getByRole('button', { name: 'Pair another device' }).click()
  const named = devices.getByRole('textbox', { name: 'New device' })
  await expect(named).toBeFocused()
  await expect(named).toHaveAccessibleDescription(
    'A new code cancels any unused one, also one made with tmag auth pair.',
  )
  await named.fill('tablet')
  await devices.getByRole('button', { name: 'Make a code' }).click()
  const invite = devices.locator('.invite')
  await expect(invite).toContainText(`Open ${origin} on it and enter the code.`)
  // It lasts ten minutes, and the bar under it runs down from all of them
  // as they pass.
  await expect(invite).toContainText(/Works once, until \d{1,2}:\d\d/)
  const share = () =>
    invite.locator('.validity-left').evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a)
  const first = await share()
  expect(first).toBeGreaterThan(0.9)
  expect(first).toBeLessThanOrEqual(1)
  await expect(device(devices, earlier?.id ?? '-')).toHaveCount(1)
  await page.waitForTimeout(2500)
  await expect(invite.locator('.invite-code')).toBeVisible()
  expect(await share()).toBeLessThan(first)

  // The other device enters the code on its own page, and this one sees it paired.
  const code = ((await invite.locator('.invite-code').textContent()) ?? '').trim()
  const other = await browser.newContext()
  const there = await other.newPage()
  await there.goto(`${origin}/`)
  await there.getByRole('textbox', { name: 'Code' }).fill(code)
  await there.getByRole('button', { name: 'Pair' }).click()
  await unfold(there)
  await expect(row(there, api)).toBeVisible()
  await expect(invite.getByRole('status')).toHaveText('tablet is paired.')
  const [saved] = await there.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]'))
  const tablet: Credential = saved.credential
  await expect(device(devices, tablet.id)).toContainText('Paired just now by e2e')
  await devices.getByRole('button', { name: 'Done' }).click()

  // The tablet pairs a laptop of its own, which goes with it: until the
  // devices are read again, the confirmation warns of any it paired.
  const laptop = await credentialBy(tablet, 'laptop')
  let reread: () => void = () => {}
  const held = new Promise<void>((go) => {
    reread = go
  })
  await page.route(
    (url) => url.pathname === '/v2/credentials',
    async (route) => {
      await held
      await route.continue()
    },
  )
  await device(devices, tablet.id).getByRole('button', { name: 'Revoke tablet' }).click()
  await expect(asked(devices)).toHaveText('tablet stops working at once, and so do any devices it paired.')
  reread()
  await expect(asked(devices)).toHaveText('tablet stops working at once, and so do the devices it paired: laptop.')
  // What tmag revoked goes as it says so: its rows leave the list at once,
  // as rows do, and show as they would unrevoked never again, while the
  // devices read again wait.
  const reading = hold()
  await page.route(
    (url) => url.pathname === '/v2/credentials',
    async (route) => {
      await reading.held
      await route.fallback()
    },
  )
  // No frame shows the tablet's row on its way out.
  const leaving = await page.evaluateHandle(
    (selector) => ({
      lingered: new Promise<boolean>((done) => {
        const look = () => {
          const e = document.querySelector(selector)
          if (!e) return done(false)
          if (e.closest('.out, [inert]') || e.getAnimations().length) return done(true)
          requestAnimationFrame(look)
        }
        look()
      }),
    }),
    `.device[data-id="${tablet.id}"]`,
  )
  await ask(devices).getByRole('button', { name: 'Revoke' }).click()
  expect(await leaving.evaluate((l) => l.lingered)).toBe(false)
  await expect(told(it)).toHaveText('Revoked tablet, and 1 device it paired.')
  // The focus the confirmation held goes on to the device before it, which stays.
  await expect(device(devices, earlier?.id ?? '-').getByRole('button', { name: 'Revoke tablet' })).toBeFocused()
  for (const gone of [tablet.id, laptop.id]) await expect(device(devices, gone)).toHaveCount(0)
  reading.go()
  await expect(device(devices, tablet.id)).toHaveCount(0)
  await expect(device(devices, laptop.id)).toHaveCount(0)
  const left = admitted()
  expect(left).toContain(c?.id)
  expect(left).not.toContain(tablet.id)
  expect(left).not.toContain(laptop.id)
  // The tablet's page hears it no longer may, and asks to pair it again.
  await expect(there.locator('.callout')).toHaveText(`${noLonger} Pair it again.`)
  await expect(there.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await other.close()
})

test('forgets the computer once the device that paired this one is revoked from it', async ({ page }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const desk = await credential()
  const phone = await credentialBy(desk, 'phone')
  await page.addInitScript(
    (s) => {
      if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
    },
    [{ name: '', credential: phone }],
  )
  await page.goto('/')
  const it = await sheet(page)
  const devices = access(it)
  await expect(devices.locator('.device').first().locator('.label')).toHaveText('phone')
  await expect(devices.locator('.device').first().locator('.pill')).toHaveText('this device')
  const pairer = device(devices, desk.id)
  // Cancel holds the focus as the confirmation opens; Escape keeps the
  // device, and the sheet, and gives the focus back to the way to revoke it.
  await pairer.getByRole('button', { name: /^Revoke/ }).click()
  await expect(ask(pairer).getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(ask(pairer)).toHaveCount(0)
  await expect(it).toBeVisible()
  await expect(pairer.getByRole('button', { name: /^Revoke/ })).toBeFocused()
  await pairer.getByRole('button', { name: /^Revoke/ }).click()
  await expect(asked(pairer)).toHaveText(
    `${desk.label} stops working at once, and so do the devices it paired: phone. This device was paired through it, so it goes too, and the page forgets localhost.`,
  )
  await ask(pairer).getByRole('button', { name: 'Revoke' }).click()
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await expect(page.locator('.notice, .callout')).toHaveCount(0)
  expect(admitted()).not.toContain(desk.id)
  expect(admitted()).not.toContain(phone.id)
})

test('leaves the credentials to the terminal on a computer that does not manage them over HTTP', async ({ page }) => {
  const [c] = await paired(page)
  const requested: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname.startsWith('/v2/credentials') && requested.push(r.url()))
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      await route.fulfill({
        response: res,
        json: { ...doc, operations: (doc.operations ?? []).filter((o: string) => o !== 'credentials') },
      })
    },
  )
  await page.goto('/')
  const it = await sheet(page)
  const devices = access(it)
  await expect(mine(devices)).toHaveText(c?.label ?? '-')
  await expect(devices.locator('.this-device .crow-s')).toHaveText(c?.id ?? '-')
  await expect(devices).toContainText('Its devices are paired and revoked in its terminal, with tmag auth.')
  await expect(devices.locator('.devices')).toHaveCount(0)
  await expect(it.getByRole('button', { name: 'Pair another device' })).toHaveCount(0)
  await machine(it).getByRole('button', { name: 'Forget localhost' }).click()
  await expect(asked(machine(it))).toContainText(`tmag auth revoke ${c?.id}`)
  expect(requested).toEqual([])
})

test('says whether a computer sends alerts, and gives the lines that send them through ntfy to one topic', async ({
  page,
}) => {
  await paired(page, '', 'two')
  await copies(page)
  // The first computer says whether it sends alerts; the second says
  // nothing of them, as an older tmag.
  let notify: boolean | undefined = false
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { notify }),
  )
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    (route) => infoAs(route, { notify: undefined }),
  )
  await page.goto('/')
  const it = await sheet(page)
  const first = it.locator('.alerts[data-name=""]')
  const second = it.locator('.alerts[data-name="two"]')
  await expect(first).toContainText('Alerts off.')
  const lines = (await first.locator('pre').textContent()) ?? ''
  const topic = /https:\/\/ntfy\.sh\/(\w+)'$/.exec(lines)?.[1] ?? ''
  expect(topic).toMatch(/^[0-9a-f]{32}$/)
  // Off may be either option missing: the lines set both, @tmag-alert to
  // what it names unless told otherwise.
  expect(lines).toBe(
    `set -g @tmag-alert blocked,finished\nset -g @tmag-notify 'curl -fsS -m 10 -H "Title: $TMAG_TITLE" -H "Click: ${origin}/#/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}" -d "$TMAG_MESSAGE" https://ntfy.sh/${topic}'`,
  )
  await expect(first).toContainText(
    `Subscribe to ${topic} in the ntfy app, reload tmux's configuration, then run tmag notify to test.`,
  )
  await first.getByRole('button', { name: 'Copy the lines' }).click()
  await expect(told(it)).toHaveText('Copied')
  expect(await copied(page)).toEqual([lines])
  // What the lines hold wraps: nothing in the sheet scrolls sideways.
  for (const el of [it.locator('.sh-body'), first.locator('pre')])
    expect(await el.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)

  // Of the other computer, neither on nor off, its sessions in the link,
  // and the same topic: one subscription gets the alerts of both.
  await expect(second).not.toContainText('Alerts on')
  await expect(second).not.toContainText('Alerts off')
  await expect(second.locator('pre')).toContainText(
    `"Click: ${origin}/#/two/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}"`,
  )
  await expect(second.locator('pre')).toContainText(`https://ntfy.sh/${topic}'`)

  // One that sends them says so, claiming no more of which than it says;
  // the page opened again keeps the topic, which the browser keeps.
  notify = true
  await page.reload()
  await expect(first.locator('.alerts-t')).toHaveText('Alerts on · localhost')
  await expect(first.locator('.alerts-what')).toHaveText('They go out while you are away from the terminal.')
  await expect(first.locator('pre')).toHaveCount(0)
  await expect(second.locator('pre')).toContainText(`https://ntfy.sh/${topic}'`)
  expect(await page.evaluate(() => localStorage.getItem('tmag.topic'))).toBe(topic)
})

test('pairs a first time with the computer that serves it, or with the one a link names', async ({ page }) => {
  await copies(page)
  await page.goto('/')
  const title = page.getByRole('heading', { name: 'Pair this device' })
  await expect(title).toBeVisible()
  // Nothing asks which computer: the one that serves the page is the one.
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  // The title starts on the keyline of what follows it, and stands in the
  // page's head, as the Now page's does.
  const at = async (l: Locator) => (await l.boundingBox())?.x ?? Number.NaN
  expect(Math.abs((await at(title)) - (await at(page.locator('.pair-lead'))))).toBeLessThan(1)
  expect(await title.evaluate((e) => !!e.closest('.p-head'))).toBe(true)
  await page.getByRole('button', { name: 'Copy the command' }).click()
  expect(await copied(page)).toEqual(['tmag auth pair phone'])

  // A link to another computer names it, and opens what it names once paired.
  await page.goto(`/#/two/s/${ops.session}`)
  await expect(page.getByRole('checkbox')).toBeChecked()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await opened(page, ops)
  await back(page)
  await unfold(page)
  await expect(row(page, ops)).toBeVisible()
  await expect(row(page, api)).toHaveCount(0)
})

test("pairs a first time with another computer at the page's own address, once the person says the code is from one", async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  // The computer that serves the page refuses another's code, and says what it may be.
  await expect(page.getByRole('alert')).toHaveText(wrong)
  const elsewhere = page.getByRole('button', { name: 'A code from another computer?' })
  await elsewhere.click()
  await expect(elsewhere).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('checkbox')).toBeChecked()
  const name = page.getByRole('textbox', { name: 'Name' })
  await expect(name).toBeFocused()
  // The name's description is the path it makes, or what keeps it from being one.
  await name.fill('Mini Box')
  await expect(name).toHaveAccessibleDescription('A name is letters a to z, digits and -, at most 32.')
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(name).toBeFocused()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await name.fill('start')
  await expect(name).toHaveAccessibleDescription("The page's own links use start: choose another name.")
  await name.fill('Two')
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /two/')
  await page.getByRole('button', { name: 'Pair' }).click()
  await unfold(page)
  await expect(row(page, ops)).toBeVisible()
  await expect(row(page, api)).toHaveCount(0)
})

test('shows the devices of a computer that stopped answering as last read, with nothing to do on them', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const [c] = await paired(page)
  const tablet = c && (await credentialBy(c, 'tablet'))
  await page.goto('/')
  const it = await sheet(page)
  const devices = access(it)
  const revoke = device(devices, tablet?.id ?? '-').getByRole('button', { name: 'Revoke tablet' })
  await expect(revoke).toBeEnabled()
  await devices.getByRole('button', { name: 'Pair another device' }).click()
  await devices.getByRole('textbox', { name: 'New device' }).fill('laptop')
  await revoke.click()
  const last = ask(devices).getByRole('button', { name: 'Revoke' })
  await expect(last).toBeEnabled()
  stopServe()
  try {
    await expect(devices.locator('.devices')).toHaveClass(/stale/, { timeout: 20_000 })
    // Its row says why.
    await expect(machine(it)).toContainText('not answering · trying again…')
    await expect(last).toBeDisabled()
    await expect(devices.getByRole('button', { name: 'Make a code' })).toBeDisabled()
    await ask(devices).getByRole('button', { name: 'Cancel' }).click()
    await expect(ask(devices)).toHaveCount(0)
    await expect(revoke).toBeDisabled()
    await devices.getByRole('button', { name: 'Cancel' }).click()
    await expect(devices.getByRole('button', { name: 'Pair another device' })).toBeDisabled()
  } finally {
    startServe()
  }
  await expect(devices.locator('.devices')).not.toHaveClass(/stale/, { timeout: 20_000 })
  await expect(machine(it)).toContainText('online')
  await expect(revoke).toBeEnabled()
  await expect(devices.getByRole('button', { name: 'Pair another device' })).toBeEnabled()
})

test('says when a code to pair another device expired, and makes another', async ({ page }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  // The first code the computer makes here lasts three seconds.
  let soon = true
  await page.route(
    (url) => url.pathname === '/v2/credentials/pair',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      if (soon) doc.pairing.expires = new Date(Date.now() + 3000).toISOString()
      soon = false
      await route.fulfill({ response: res, json: doc })
    },
  )
  await page.goto('/')
  const devices = access(await sheet(page))
  const code = devices.locator('.invite-code')
  await devices.getByRole('button', { name: 'Pair another device' }).click()
  await devices.getByRole('textbox', { name: 'New device' }).fill('tablet')
  await devices.getByRole('button', { name: 'Make a code' }).click()
  await expect(code).toBeFocused()
  // As it expires, the focus the code held goes to the way to make
  // another, the one thing to do there.
  await expect(devices.locator('.invite').getByRole('status')).toHaveText('The code for tablet expired.', {
    timeout: 10_000,
  })
  const another = devices.getByRole('button', { name: 'Make another' })
  await expect(another).toBeFocused()
  await expect(another).toHaveClass(/\bbtn-primary\b/)
  await another.click()
  const label = devices.getByRole('textbox', { name: 'New device' })
  await expect(label).toBeFocused()
  await expect(label).toHaveValue('tablet')
  await devices.getByRole('button', { name: 'Make a code' }).click()
  await expect(code).toBeFocused()
  await page.waitForTimeout(1500)
  await expect(devices.locator('.invite')).not.toContainText('expired')
  await devices.getByRole('button', { name: 'Hide the code' }).click()
  await expect(devices.getByRole('button', { name: 'Pair another device' })).toBeFocused()
})

test('says why it could not revoke this device as it forgets a computer, and forgets it anyway', async ({ page }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const [, second] = await paired(page, '', 'two')
  await page.route(
    (url) => url.pathname === '/two/v2/credentials/revoke',
    (route) =>
      route.fulfill({
        status: 503,
        json: { schema: 'tmag/http/v2', error: { code: 'authorization_unavailable', message: 'not now' } },
      }),
  )
  await page.goto('/')
  const it = await sheet(page)
  const two = machine(it, 'two')
  await two.getByRole('button', { name: 'Forget two' }).click()
  const confirm = ask(two)
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
  // The last step keeps the focus while it runs, and why it failed is said.
  await page.keyboard.press('Tab')
  await expect(confirm.getByRole('button', { name: 'Forget', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(confirm.getByRole('alert')).toHaveText('It did not revoke this device: not now.')
  const anyway = confirm.getByRole('button', { name: 'Forget anyway' })
  await expect(anyway).toBeFocused()
  await expect(confirm).toContainText(`tmag auth revoke ${second?.id}`)
  // Forgotten, the computer beside it takes the focus.
  await page.keyboard.press('Enter')
  await expect(it.locator('.comp')).toHaveCount(1)
  await expect(machine(it).locator('.crow-t')).toBeFocused()
  // Its credential is the person's to revoke there.
  expect(admitted('two')).toContain(second?.id)
  person(`tmag auth revoke ${second?.id}`, 'two')
})

test('pairs another device with another computer at the address that adds one', async ({ page, browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page, 'two')
  await page.goto('/')
  // A device paired with it tells the other one where to go, and what to name it.
  const it = await sheet(page)
  const two = access(it, 'two')
  await two.getByRole('button', { name: 'Pair another device' }).click()
  await two.getByRole('textbox', { name: 'New device' }).fill('laptop')
  await two.getByRole('button', { name: 'Make a code' }).click()
  await expect(two.locator('.invite')).toContainText(
    `Open ${origin}/#/add on it, name the computer two, and enter the code.`,
  )
  const code = ((await two.locator('.invite-code').textContent()) ?? '').trim()
  // There, the address that adds a computer means another one.
  const other = await browser.newContext()
  const there = await other.newPage()
  await there.goto(`${origin}/#/add`)
  await expect(there.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await expect(there.getByRole('checkbox')).toBeChecked()
  await there.getByRole('textbox', { name: 'Name' }).fill('two')
  await there.getByRole('textbox', { name: 'Code' }).fill(code)
  await there.getByRole('button', { name: 'Pair' }).click()
  await unfold(there)
  await expect(row(there, ops)).toBeVisible()
  await other.close()
  await expect(two.locator('.invite').getByRole('status')).toHaveText('laptop is paired.')
  await two.getByRole('button', { name: 'Done' }).click()
  await expect(two.getByRole('button', { name: 'Pair another device' })).toBeFocused()
  // Beside another computer, adding one pairs the computer that serves the
  // page unless the person says it is another.
  await it.getByRole('button', { name: 'Add computer' }).click()
  await expect(it.getByRole('checkbox')).not.toBeChecked()
  await expect(it.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
  await expect(it.getByRole('textbox', { name: 'Code' })).toBeFocused()
})

test('says when tmag serve is gone, and picks up where it was when it is back', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await opened(page, api)
  stopServe()
  try {
    await expect(notices(page)).toContainText('Trying again…', { timeout: 20_000 })
  } finally {
    startServe()
  }
  await expect(notices(page)).toHaveCount(0, { timeout: 20_000 })
  await prompt(page, 'after the restart')
  await expect.poll(() => said(api)).toContain('after the restart')
  await expect(page.getByText('answered: after the restart')).toBeVisible({ timeout: 15_000 })
})

test('says when tmag on the computer is older than the page needs', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.6.0', operations: undefined }),
  )
  await page.goto('/')
  await unfold(page)
  await expect(row(page, api)).toBeVisible()
  await expect(notices(page)).toHaveText(
    'tmag 0.6.0 on the computer is older than this page needs. Update it to 0.7.0 or later.',
  )
  // Its row in the computers' sheet says it too, among what it says of it.
  const it = machine(await sheet(page))
  await expect(it).toContainText('online · tmag 0.6.0 · ')
  await expect(it.locator('b')).toHaveText('older than this page needs: update it to 0.7.0 or later')
})

test('says what updating tmag on a computer that reads no changes brings', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      await route.fulfill({
        response: res,
        json: { ...doc, operations: (doc.operations ?? []).filter((o: string) => o !== 'changes') },
      })
    },
  )
  await page.goto('/')
  const it = await sheet(page)
  await expect(machine(it).locator('b')).toHaveText('update to use Changes')
  await expect(notices(page)).toHaveCount(0)
})

test('asks to pair again once the credential is revoked', async ({ page }) => {
  const [c] = await paired(page)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, api)).toBeVisible()
  person(`tmag auth revoke ${c?.id}`)
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await expect(page.locator('.callout')).toHaveText(`${noLonger} Pair it again.`)
})

test('tells how to let tmag serve accept an address it refuses', async ({ page }) => {
  await page.goto(`http://127.0.0.1:${port}/`)
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    `tmag serve does not accept this page's address. On the computer, set -g @tmag-serve '--host 127.0.0.1:${port} --origin http://127.0.0.1:${port}' and restart serve.`,
  )
})

test('works with several computers as one inbox, each by a credential of its own', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, api)).toBeVisible()
  await expect(row(page, ops)).toHaveCount(0)

  const it = await sheet(page)
  // The way to add a computer gives way at once to the form, which unfolds,
  // as the way to pair another device does.
  const opening = seen(page, `${toAdd} > .adds-box`)
  await it.getByRole('button', { name: 'Add computer' }).click()
  expect((await opening).names).toContain('grid-template-rows')
  await expect(it.getByRole('button', { name: 'Add computer' })).toHaveCount(0)
  await expect(page.locator(`${toAdd} > .fold:not(.adds-box)`)).toHaveCount(0)
  // Beside the computer that serves the page, it can only be another,
  // named by the path the page reaches it at.
  await expect(it.getByRole('checkbox')).toHaveCount(0)
  const name = it.getByRole('textbox', { name: 'Name' })
  await expect(name).toBeFocused()
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /name/')
  await name.fill('Two')
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /two/')
  await it.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  const closing = seen(page, `${toAdd} > .adds-box.out`)
  await it.getByRole('button', { name: 'Pair', exact: true }).click()
  // Paired, the form folds away under the way to add one and leaves the
  // focus on the computer it added; closed, the sheet goes back to the list.
  expect((await closing).names).toContain('grid-template-rows')
  await expect(it.locator('.comp')).toHaveCount(2)
  await expect(machine(it, 'two').locator('.crow-t')).toBeFocused()
  await expect(it.getByRole('textbox', { name: 'Code' })).toHaveCount(0)
  await it.getByRole('button', { name: 'Close' }).click()
  await expect(it).toHaveCount(0)
  await expect(page).toHaveURL(inbox)
  // With several computers, a row says which it is on.
  await expect(row(page, ops).locator('.row-meta')).toContainText('two')
  await expect(row(page, api).locator('.row-meta')).toContainText('localhost')

  await tap(page, ops)
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await prompt(page, 'from the other computer')
  await expect.poll(() => said(ops)).toContain('from the other computer')
  await expect(page.getByText('answered: from the other computer')).toBeVisible({ timeout: 15_000 })

  // The first computer at a second address is the same computer.
  const before = serves('credentials') ? admitted() : []
  await page.goto('/#/add')
  const adding = page.getByRole('dialog', { name: 'Add a computer' })
  await adding.getByRole('textbox', { name: 'Name' }).fill('again')
  await adding.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await adding.getByRole('button', { name: 'Pair' }).click()
  if (serves('credentials')) {
    // The page revokes the credential it just made there.
    await expect(adding.getByRole('alert')).toHaveText('That is localhost, which the page already works with.')
    await expect.poll(() => admitted()).toEqual(before)
  } else {
    await expect(adding.getByRole('alert')).toContainText(
      'That is localhost, which the page already works with. On it, revoke the credential just made: tmag auth revoke ',
    )
  }

  await page.goto('/')
  const all = await sheet(page)
  await machine(all, 'two').getByRole('button', { name: 'Forget two' }).click()
  await ask(machine(all, 'two')).getByRole('button', { name: 'Forget', exact: true }).click()
  await expect(all.locator('.comp')).toHaveCount(1)
  await all.getByRole('button', { name: 'Close' }).click()
  await unfold(page)
  await expect(row(page, ops)).toHaveCount(0)
  await expect(row(page, api)).toBeVisible()
})

test("lines a computer's row and its devices' up on the sheet's keylines, with what acts on each at its end and what adds to each alike under it", async ({
  browser,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const { context, page, mine: own } = await desktop(browser)
  const other = own && (await credentialBy(own, 'tablet'))
  await page.goto('/')
  const it = await sheet(page)
  const devices = access(it)
  const tablet = device(devices, other?.id ?? '-')
  const revoke = tablet.getByRole('button', { name: 'Revoke tablet' })
  await expect(revoke).toBeVisible()
  await it.evaluate((e) =>
    Promise.all(
      [...(e.closest('.ov')?.getAnimations({ subtree: true }) ?? [])]
        .filter((a) => a.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished),
    ),
  )
  // The computers and the devices stand on one pair of keylines, the
  // sheet's; each row spans its group, as the hairline between rows does.
  const keylines = await edgesOf(it.locator('.cgroup').first())
  const group = await edgesOf(devices.locator('.cgroup'))
  expect(onLine(group, keylines)).toBe(true)
  expect(onLine(await edgesOf(tablet), group)).toBe(true)
  expect(onLine(await edgesOf(machine(it)), keylines)).toBe(true)
  // A row's words start 14 px in; what acts on it ends 12 px short of its end,
  // the way to forget a computer where the way to revoke a device does.
  expect(Math.abs((await edgesOf(tablet.locator('.label'))).left - group.left - 14)).toBeLessThan(0.5)
  expect(Math.abs((await edgesOf(revoke)).right - (group.right - 12))).toBeLessThan(0.5)
  const forget = machine(it).getByRole('button', { name: 'Forget localhost' })
  expect(Math.abs((await edgesOf(forget)).right - (keylines.right - 12))).toBeLessThan(0.5)
  // The ways to add a computer and to pair another device, and the way to
  // the devices' ids under them, start on the keyline: what a hover fills
  // stays within it.
  const add = it.getByRole('button', { name: 'Add computer' })
  const pair = devices.getByRole('button', { name: 'Pair another device' })
  const ids = devices.getByRole('button', { name: 'Ids for tmag auth' })
  for (const b of [add, pair, ids]) expect(Math.abs((await edgesOf(b)).left - keylines.left)).toBeLessThan(0.5)
  // They are one size of control, in one type, and the ways to add stand
  // as far under the group each adds to.
  const box = (l: Locator) =>
    l.evaluate((e) => {
      const r = e.getBoundingClientRect()
      const s = getComputedStyle(e)
      return { top: r.top, height: r.height, font: `${s.fontSize} ${s.fontWeight}` }
    })
  const [a, p, d] = await Promise.all([box(add), box(pair), box(ids)])
  const [computers, admits] = await Promise.all([box(it.locator('.cgroup').first()), box(devices.locator('.cgroup'))])
  expect(new Set([a.height, p.height, d.height]).size).toBe(1)
  expect(new Set([a.font, p.font, d.font]).size).toBe(1)
  expect(Math.abs(a.top - (computers.top + computers.height) - (p.top - (admits.top + admits.height)))).toBeLessThan(
    0.5,
  )
  await context.close()
})

test('says why it forgot a computer while it works with another', async ({ page }) => {
  const [, two] = await paired(page, '', 'two')
  await page.goto('/')
  await unfold(page)
  await expect(row(page, ops)).toBeVisible()
  person(`tmag auth revoke ${two?.id}`, 'two')
  const forgot = page.getByRole('alert')
  await expect(forgot).toContainText(
    'The computer two no longer accepts this device: its credential was revoked or expired.',
    { timeout: 15_000 },
  )
  await expect(row(page, ops)).toHaveCount(0)
  await expect(row(page, api)).toBeVisible()
  await forgot.getByRole('link', { name: 'Pair it again' }).click()
  const adding = page.getByRole('dialog', { name: 'Add a computer' })
  await expect(adding).toBeVisible()
  // Closed, the sheet leaves the notice, which the person dismisses.
  await adding.getByRole('button', { name: 'Close' }).click()
  await expect(adding).toHaveCount(0)
  await forgot.getByRole('button', { name: 'Dismiss' }).click()
  await expect(forgot).toHaveCount(0)
})

test('keeps a credential the computer issued when it does not say at once which it is', async ({ page }) => {
  await paired(page)
  let failed = false
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    (route) => {
      if (failed) return route.continue()
      failed = true
      return route.fulfill({ status: 503, json: { schema: 'tmag/http/v2', error: { code: 'busy', message: 'later' } } })
    },
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await unfold(page)
  await expect(row(page, ops)).toBeVisible({ timeout: 15_000 })
  expect(failed).toBe(true)
  await expect((await sheet(page)).locator('.comp')).toHaveCount(2)
})

test('offers only what the computer serves', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'inspect', 'watch', 'read', 'request'] }),
  )
  await open(page, api)
  await expect(page.getByText('tmag has no way to prompt this session.')).toBeVisible()
})

test('goes on to what a link names once the computer it names is added', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  const adding = page.getByRole('dialog', { name: 'Add a computer' })
  await expect(adding).toBeVisible()
  await expect(adding.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  await adding.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await adding.getByRole('button', { name: 'Pair' }).click()
  await opened(page, ops)
  await expect(adding).toHaveCount(0)
})

test('has the keyboard on the sheet that adds a computer as it shows, before anything is typed', async ({ page }) => {
  await paired(page)
  await page.goto('/')
  // Where the focus is as the sheet is put on the page, before the browser
  // paints it, which is as soon as anything could be typed into it.
  await page.evaluate(() => {
    const w = window as unknown as { shown?: string }
    new MutationObserver((_, watching) => {
      const it = document.querySelector('[role="dialog"]')
      if (!it) return
      w.shown = it.contains(document.activeElement) ? 'sheet' : (document.activeElement?.tagName ?? 'nothing')
      watching.disconnect()
    }).observe(document.body, { subtree: true, childList: true })
  })
  await page.goto('/#/add')
  await expect.poll(() => page.evaluate(() => (window as unknown as { shown?: string }).shown)).toBe('sheet')
})

test('keeps the pairing a page made before it worked with several computers', async ({ page }) => {
  const c = await credential()
  await page.addInitScript((c) => {
    if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.credential', JSON.stringify(c))
  }, c)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, api)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tmag.credential'))).toBeNull()
  expect(await kept(page)).toBe(1)
})

test('works with a computer once, though it said which it is only after another address of it was added', async ({
  page,
}) => {
  await paired(page)
  let refused = 0
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => (refused++ < 1 ? route.fulfill({ status: 503, json: {} }) : route.continue()),
  )
  const before = serves('credentials') ? admitted() : []
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  // A notice says it; another may say meanwhile that no computer answers
  // yet, as localhost tries again after its refusal.
  const notice = notices(page).and(page.getByRole('alert'))
  if (serves('credentials')) {
    // Found out late, the credential just made is revoked as well.
    await expect(notice).toContainText('That is localhost, which the page already works with.', {
      timeout: 20_000,
    })
    await expect(notice).not.toContainText('tmag auth revoke')
    await expect.poll(() => admitted()).toEqual(before)
  } else {
    await expect(notice).toContainText(
      'That is localhost, which the page already works with. On it, revoke the credential just made: tmag auth revoke ',
      { timeout: 20_000 },
    )
  }
  await page.goto('/')
  await unfold(page)
  await expect(row(page, api)).toHaveCount(1)
  await expect((await sheet(page)).locator('.comp')).toHaveCount(1)
})

test('keeps a credential just issued while the computer has not said which it is, across a reload', async ({
  page,
}) => {
  await paired(page)
  let hold = true
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    async (route) => {
      while (hold) await new Promise((r) => setTimeout(r, 100))
      await route.continue()
    },
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect.poll(() => kept(page)).toBe(2)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, ops)).toHaveCount(0)
  hold = false
  await expect(row(page, ops)).toBeVisible({ timeout: 20_000 })
})

test('keeps no credential it made at another address of a computer, and names the one it could not revoke', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  const before = admitted()
  // The page's revocation of it never arrives.
  await page.route(
    (url) => url.pathname === '/again/v2/credentials/revoke',
    (route) => route.abort(),
  )
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.getByRole('alert')).toContainText('still list the credential just made, ')
  const made = admitted().filter((id) => !before.includes(id))
  expect(made).toHaveLength(1)
  await expect(page.getByRole('alert')).toHaveText(
    `That is localhost, which the page already works with. If its devices under Computers still list the credential just made, ${made[0]}, revoke it there.`,
  )
  // No one holds it: the page kept no token of it.
  const saved = await page.evaluate(() => localStorage.getItem('tmag.computers') ?? '')
  expect(saved).not.toContain(made[0])
  // The person revokes it among the devices of the computer the page kept.
  await page.goto('/')
  const it = await sheet(page)
  const devices = access(it)
  await device(devices, made[0] ?? '-')
    .getByRole('button', { name: /^Revoke/ })
    .click()
  await ask(devices).getByRole('button', { name: 'Revoke' }).click()
  await expect(told(it)).toContainText('Revoked')
  expect(admitted()).toEqual(before)
})

test('tells what became of the credential made at another address of a computer, though the person left', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  const answer = await unrevoked(page)
  await page.goto('/')
  const it = await sheet(page)
  await it.getByRole('button', { name: 'Add computer' }).click()
  await pairsAgain(page, it)
  // The person leaves the form while the revocation is on its way, which
  // ends while the form still folds away: the person left it all the same.
  const play = await paused(page, `${toAdd} > .adds-box.out`)
  await it.locator('.pairing').getByRole('button', { name: 'Cancel' }).click()
  await expect(it.getByRole('button', { name: 'Add computer' })).toBeFocused()
  const going = it.locator('.adds-box.out .pairing')
  await expect(going).toHaveCount(1)
  answer()
  // It shows on the page under the sheet, as the page was, and is the
  // person's to act on once the sheet closes.
  await expect(page.locator('.notice', { hasText: twin })).toBeVisible()
  await expect(going.locator('[role="alert"]')).toHaveCount(0)
  await play()
  await expect(going).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(notices(page).and(page.getByRole('alert'))).toContainText(twin)
})

test('opens a form of its own each time the person adds a computer, though the last still folds away pairing', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  const answer = await unrevoked(page)
  await page.goto('/')
  const it = await sheet(page)
  await it.getByRole('button', { name: 'Add computer' }).click()
  await pairsAgain(page, it)
  // The person leaves the form while the revocation is on its way, and
  // opens it again from the keyboard as it folds away.
  const play = await paused(page, `${toAdd} > .adds-box.out`)
  await it.locator('.pairing').getByRole('button', { name: 'Cancel' }).click()
  await expect(it.locator('.adds-box.out .pairing')).toHaveCount(1)
  await expect(it.getByRole('button', { name: 'Add computer' })).toBeFocused()
  await page.keyboard.press('Enter')
  // It is a new form, as the first was: empty, waiting on nothing, its
  // first field taking the keyboard.
  const name = it.getByRole('textbox', { name: 'Name' })
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('')
  await expect(it.getByRole('textbox', { name: 'Code' })).toHaveValue('')
  await expect(it.locator('.pairing')).toHaveAttribute('aria-busy', 'false')
  // What became of the pairing the person left is told on the page, not in
  // the form they opened since.
  answer()
  await expect(page.locator('.notice', { hasText: twin })).toBeVisible()
  await expect(it.locator('.pairing [role="alert"]')).toHaveCount(0)
  await play()
})

test('tells what became of the credential made at another address of a computer, though the sheet that adds it was going', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  const answer = await unrevoked(page)
  await page.goto('/#/add')
  const adding = page.getByRole('dialog', { name: 'Add a computer' })
  await pairsAgain(page, adding)
  // The person closes the sheet while the revocation is on its way, which
  // ends while the sheet still plays its way out: the person left it all the
  // same, and what became of it is theirs to see on the page.
  const play = await paused(page, '.ov.out')
  await adding.getByRole('button', { name: 'Close' }).click()
  const going = page.locator('.ov.out')
  await expect(going).toHaveCount(1)
  answer()
  await expect(notices(page).and(page.getByRole('alert'))).toContainText(twin)
  await expect(going).toHaveCount(1)
  await expect(going.locator('[role="alert"]')).toHaveCount(0)
  await play()
  await expect(going).toHaveCount(0)
})

test('works once with a computer it kept twice', async ({ page }) => {
  const [a, b] = [await credential(), await credential()]
  const info = await page.request.get('/v2/info', { headers: { Authorization: `Bearer ${a?.token}` } })
  const { instance } = await info.json()
  await page.addInitScript(
    (s) => {
      if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
    },
    [
      { name: '', credential: a, instance },
      { name: 'again', credential: b, instance },
    ],
  )
  // The address kept says which computer it is first; the other has said nothing yet.
  await page.route(
    (url) => url.pathname === '/again/v2/info',
    async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue().catch(() => {})
    },
  )
  await page.goto('/')
  const notice = notices(page).and(page.getByRole('alert'))
  await expect(notice).toContainText('That is localhost, which the page already works with.')
  await unfold(page)
  await expect(row(page, api)).toHaveCount(1)
  await expect((await sheet(page)).locator('.comp')).toHaveCount(1)
  await page.keyboard.press('Escape')
  if (serves('credentials')) {
    // The credential of the address it forgot is revoked, by what the kept one said.
    await expect(notice).not.toContainText('tmag auth revoke')
    await expect.poll(() => admitted()).not.toContain(b?.id)
    expect(admitted()).toContain(a?.id)
  }
})

test('reads nothing of a session its computer does not serve', async ({ page }) => {
  await paired(page)
  const reads: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname === '/v2/read' && reads.push(r.url()))
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'watch'] }),
  )
  await open(page, api)
  await expect(page.getByText("tmag on this computer does not read a session's turns.")).toBeVisible()
  expect(reads).toEqual([])
})

test('forgets where a link went once the person leaves adding its computer', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  const adding = page.getByRole('dialog', { name: 'Add a computer' })
  await expect(adding.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  // Closing it goes back to the link it came from, and Back on to the sessions.
  await adding.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('button', { name: 'Add it' })).toBeVisible()
  await back(page)
  const it = await sheet(page)
  await it.getByRole('button', { name: 'Add computer' }).click()
  await expect(it.getByRole('textbox', { name: 'Name' })).toHaveValue('')
})

test('watches a computer once, though the page wakes while it says which it is', async ({ page }) => {
  await paired(page)
  const watches: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname === '/v2/watch' && watches.push(r.url()))
  let hold = true
  await page.route(
    (url) => url.pathname === '/v2/info',
    async (route) => {
      while (hold) await new Promise((r) => setTimeout(r, 100))
      await route.continue()
    },
  )
  await page.goto('/')
  await page.evaluate(() => dispatchEvent(new Event('online')))
  hold = false
  await unfold(page)
  await expect(row(page, api)).toBeVisible()
  await page.waitForTimeout(1000)
  expect(watches).toHaveLength(1)
})

test('sends to a session of a computer that serves sends but not reads', async ({ page }) => {
  await paired(page)
  const reads: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname === '/v2/read' && reads.push(r.url()))
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'watch', 'send'] }),
  )
  await open(page, api)
  await prompt(page, 'sent without reading')
  await expect.poll(() => said(api)).toContain('sent without reading')
  expect(reads).toEqual([])
})

test('leaves the person where they went while a pairing they left ends', async ({ page }) => {
  await paired(page)
  let hold = true
  await page.route(
    (url) => url.pathname === '/two/v2/info',
    async (route) => {
      while (hold) await new Promise((r) => setTimeout(r, 100))
      await route.continue()
    },
  )
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  const adding = page.getByRole('dialog', { name: 'Add a computer' })
  await adding.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await adding.getByRole('button', { name: 'Pair' }).click()
  await expect.poll(() => kept(page)).toBe(2)
  await adding.getByRole('button', { name: 'Close' }).click()
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await back(page)
  await expect(page).toHaveURL(inbox)
  await unfold(page)
  await tap(page, api)
  // The pairing ends once the computer it added is watched.
  const watched = page.waitForRequest((r) => new URL(r.url()).pathname === '/two/v2/watch')
  hold = false
  await watched
  await expect(page).toHaveURL(new RegExp(`#/s/${api.session}$`))
})

test('works with no computer that does not say which it is', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { instance: undefined }),
  )
  await page.goto('/')
  // A failure that is not the network's is said plainly at once, marked in
  // a failure's red.
  const notice = notices(page)
  await expect(notice).toContainText('does not say which computer it is')
  await expect(notice).toHaveClass(/\bis-failed\b/)
  expect(await notice.locator('.notice-mark').evaluate((e) => getComputedStyle(e).color)).toBe(
    await tint(page, '--failed'),
  )
  expect(await notice.evaluate((e) => getComputedStyle(e).color)).toBe(await tint(page, '--text-1'))
  await expect(page.locator('li.row a.row-link')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Idle', exact: true })).toHaveCount(0)
  // It offers no start there either.
  await expect(page.getByRole('link', { name: /^New agent/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Start/ })).toHaveCount(0)
  await open(page, api)
  await expect(page.locator('.gone')).toContainText('does not say which computer it is')
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0)
})

test('says once, in the head, that a computer stopped answering, and shows its sessions as they were', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(page.getByRole('button', { name: 'Allow' })).toBeEnabled()
  await back(page)
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    // The head says it, under its title and over the list, quietly, in one line.
    const notice = notices(page)
    await expect(notice).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    await expect(notice).toHaveClass(/\bis-quiet\b/)
    expect(await notice.evaluate((e) => getComputedStyle(e).color)).toBe(await tint(page, '--text-3'))
    const look = await notice.evaluate((e) => {
      const text = e.querySelector('.notice-t')?.getBoundingClientRect()
      const title = e.closest('.p-head')?.querySelector('.p-nav')?.getBoundingClientRect()
      return {
        lines: (text?.height ?? 0) / Number.parseFloat(getComputedStyle(e).lineHeight),
        under: (e.getBoundingClientRect().top ?? 0) - (title?.bottom ?? Number.POSITIVE_INFINITY),
        bottom: e.getBoundingClientRect().bottom,
      }
    })
    expect(look.lines).toBeLessThan(1.5)
    expect(look.under).toBeGreaterThanOrEqual(0)
    expect(look.bottom).toBeLessThanOrEqual((await row(page, api).boundingBox())?.y ?? 0)
    // The rows say as of when, and nothing else says it does not answer.
    await expect(row(page, api)).toContainText(/as of \d\d:\d\d/)
    await expect(page.getByText(silence)).toHaveCount(1)
    // In its session, the head says as of when, and its request cannot be
    // answered; the page's head says it as the list's did.
    await tap(page, api)
    await expect(page.getByText(/as of \d\d:\d\d/).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Allow' })).toBeDisabled()
    await expect(notices(page)).toHaveText('The computer does not answer. Trying again…')
    await expect(page.getByText(silence)).toHaveCount(1)
  } finally {
    startServe()
  }
  await expect(notices(page)).toHaveCount(0, { timeout: 20_000 })
  await page.getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await back(page)
  // Its row may rest folded by now, its turn seen: nothing says as of when.
  await expect(page.getByText(/as of \d\d:\d\d/)).toHaveCount(0)
})

test('says plainly that a computer has not answered once it has not for 30 s, on whichever page shows it', async ({
  page,
}) => {
  await page.clock.install()
  await paired(page)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    const notice = notices(page)
    await expect(notice).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    await page.clock.fastForward(31_000)
    const plain = /^localhost has not answered since \d\d:\d\d\. Trying again…$/
    await expect(notice).toHaveText(plain)
    await expect(notice).toHaveClass(/\bis-failed\b/)
    // The session's head says it as plainly as the list's did.
    await tap(page, api)
    await opened(page, api)
    await expect(notices(page)).toHaveText(plain, { timeout: 2_000 })
  } finally {
    startServe()
  }
  await expect(notices(page)).toHaveCount(0, { timeout: 20_000 })
})

test('says the turns of a session show once its computer answers, which it has not since the page opened', async ({
  page,
}) => {
  await paired(page)
  const refused = (url: URL) => url.pathname.startsWith('/v2/')
  await page.route(refused, (route) => route.abort('failed'))
  await open(page, api)
  await expect(notices(page)).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
  // Nothing is read while the session is not known: the page says when
  // its turns show, quietly, and nothing runs.
  const waits = page.getByText('Its turns show once localhost answers.')
  await expect(waits).toBeVisible()
  await expect(page.getByText('Reading its turns…')).toHaveCount(0)
  await page.unroute(refused)
  // Once it answers and shows the session, its turns are read.
  await expect(waits).toHaveCount(0, { timeout: 20_000 })
  await expect(notices(page)).toHaveCount(0)
})

test("says in the computer's own row of the computers' sheet that it does not answer, and once", async ({ page }) => {
  await paired(page)
  await page.goto('/')
  await unfold(page)
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    await expect(notices(page)).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    // The sheet leaves the page as it was, and says it in the computer's
    // row, in its own words, not again in the notice's.
    const it = await sheet(page)
    await expect(machine(it)).toContainText('not answering · trying again…')
    await expect(it.getByText(silence)).toHaveCount(0)
    await expect(page.getByText(silence)).toHaveCount(1)
    // Beside the sessions, the notice is under the list's head, and on the stage none.
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('.d-list .notice')).toHaveText('The computer does not answer. Trying again…')
    await expect(page.locator('.notice')).toHaveCount(1)
    await expect(machine(it)).toContainText('not answering · trying again…')
  } finally {
    startServe()
  }
  await expect(notices(page)).toHaveCount(0, { timeout: 20_000 })
})
