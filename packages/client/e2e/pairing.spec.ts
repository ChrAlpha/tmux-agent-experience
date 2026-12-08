import { expect, type Locator } from '@playwright/test'
import type { Credential } from '../src/contract'
import {
  api,
  back,
  computers,
  copied,
  copies,
  desktop,
  device,
  docs,
  edgesOf,
  infoAs,
  keylinesOf,
  onLine,
  open,
  ops,
  paired,
  prompt,
  row,
  settled,
  silence,
  tap,
  test,
  thisDevice,
  tint,
  washOf,
  web,
} from './helpers'
import {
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

test('pairs with a code and opens the session it was sent to', async ({ page }) => {
  await open(page, api)
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Code' }).fill('WRONGCODE')
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'That code is wrong, used or expired: get another. If another computer made it, name that computer.',
  )

  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode().toLowerCase())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.locator('header .name')).toHaveText('api')
  await back(page)
  for (const a of [api, web, docs]) await expect(row(page, a)).toBeVisible()
  await expect(thisDevice(await computers(page))).toContainText('e2e')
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
  await expect(page.getByRole('alert')).toHaveText(
    'That code is wrong, used or expired: get another. If another computer made it, name that computer.',
  )
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(thisDevice(await computers(page))).toContainText('e2e')
})

test('forgets the device without reading on after it', async ({ page }, info) => {
  const [c] = await paired(page)
  await open(page, docs)
  await expect(page.locator('.timeline')).toBeVisible()
  // The turn ends with its reply unwritten, so the page means to read it again.
  const text = `a task to leave on ${info.project.name}`
  await page.route(
    (url) => url.pathname === '/v2/read' && url.searchParams.has('turns'),
    async (route) => {
      const res = await route.fetch()
      const doc = await res.json()
      const last = doc.turns?.at(-1)
      if (last?.reply === `answered: ${text}`) last.reply = ''
      await route.fulfill({ response: res, json: doc })
    },
  )
  await prompt(page, text)
  await expect(page.locator('.turn').last().locator('.muted')).toHaveText('No reply', { timeout: 15_000 })
  // A device this one paired goes with it, where the computer manages its
  // credentials over HTTP; another leaves them to the terminal.
  const tablet = serves('credentials') && c ? await credentialBy(c, 'tablet') : undefined
  await back(page)
  await computers(page)
  await page.getByRole('button', { name: 'Forget this computer' }).click()
  await expect(page.locator('.confirm')).toContainText(
    tablet ? 'which stops admitting this device, and the devices it paired: tablet.' : 'tmag auth revoke',
  )
  await page.getByRole('button', { name: 'Forget', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  if (tablet) {
    expect(admitted()).not.toContain(c?.id)
    expect(admitted()).not.toContain(tablet.id)
  }
  await page.waitForTimeout(3500)
  await expect(page.locator('.notice')).toHaveCount(0)
})

test('pairs another device from the page, and revokes it with the devices it paired', async ({ page, browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const [c] = await paired(page)
  await page.goto('/')
  const it = (await computers(page)).first()
  await expect(it.locator('.device').first()).toContainText('this device')
  // The ids tmag auth names the devices by are under them, once the person
  // asks for them, and in no row.
  await expect(it.locator('.device').first()).not.toContainText(c?.id ?? '-')
  const ids = it.locator('.ids')
  await expect(ids.locator('dl')).toBeHidden()
  await ids.locator('.disclose').click()
  const mine = ids.locator('.id-row').first()
  await expect(mine.locator('dt')).toHaveText('e2e · this device')
  await expect(mine.locator('dd')).toHaveText(c?.id ?? '')
  await ids.locator('.disclose').click()
  await expect(ids.locator('dl')).toBeHidden()
  // A device of the same name paired through this one elsewhere, which the
  // list does not show yet, is not the one a code made now is for.
  const earlier = c && (await credentialBy(c, 'tablet'))
  await it.getByRole('button', { name: 'Pair another device' }).click()
  const named = it.getByRole('textbox', { name: 'New device' })
  await expect(named).toHaveAccessibleDescription(
    'A new code cancels any unused one, also one made with tmag auth pair.',
  )
  await named.fill('tablet')
  await it.getByRole('button', { name: 'Make a code' }).click()
  await expect(it.locator('.invite')).toContainText(`Open ${origin} on it and enter the code.`)
  // It lasts ten minutes, and the bar under it runs down from all of them
  // as they pass.
  await expect(it.locator('.invite')).toContainText(/Works once, until \d{1,2}:\d\d/)
  const share = () =>
    it.locator('.validity-left').evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a)
  const first = await share()
  expect(first).toBeGreaterThan(0.9)
  expect(first).toBeLessThanOrEqual(1)
  await expect(device(it, earlier?.id ?? '-')).toHaveCount(1)
  await page.waitForTimeout(2500)
  await expect(it.locator('.invite .code')).toBeVisible()
  expect(await share()).toBeLessThan(first)

  // The other device enters the code on its own page, and this one sees it paired.
  const code = ((await it.locator('.invite .code').textContent()) ?? '').trim()
  const other = await browser.newContext()
  const there = await other.newPage()
  await there.goto(`${origin}/`)
  await there.getByRole('textbox', { name: 'Code' }).fill(code)
  await there.getByRole('button', { name: 'Pair' }).click()
  await expect(row(there, api)).toBeVisible()
  await expect(it.locator('.invite [role="status"]')).toHaveText('tablet is paired.')
  const [saved] = await there.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]'))
  const tablet: Credential = saved.credential
  await expect(device(it, tablet.id)).toContainText('Paired just now by e2e')
  await it.getByRole('button', { name: 'Done' }).click()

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
  await device(it, tablet.id).getByRole('button', { name: 'Revoke tablet' }).click()
  await expect(it.locator('.confirm p')).toHaveText('tablet stops working at once, and so do any devices it paired.')
  reread()
  await expect(it.locator('.confirm p')).toHaveText(
    'tablet stops working at once, and so do the devices it paired: laptop.',
  )
  await it.locator('.confirm').getByRole('button', { name: 'Revoke' }).click()
  await expect(page.locator('.snack-text')).toHaveText('Revoked tablet, and 1 device it paired.')
  // The focus the confirmation held goes on to the device before it, which stays.
  await expect(device(it, earlier?.id ?? '-').getByRole('button', { name: 'Revoke tablet' })).toBeFocused()
  await expect(device(it, tablet.id)).toHaveCount(0)
  await expect(device(it, laptop.id)).toHaveCount(0)
  const left = admitted()
  expect(left).toContain(c?.id)
  expect(left).not.toContain(tablet.id)
  expect(left).not.toContain(laptop.id)
  // The tablet's page hears it no longer may.
  await expect(there.locator('.notice')).toHaveText(
    'The computer no longer accepts this device: its credential was revoked or expired. Pair it again.',
  )
  await other.close()
})

test('forgets the computer once the device that paired this one is revoked from it', async ({ page }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const desk = await credential()
  const mine = await credentialBy(desk, 'phone')
  await page.addInitScript(
    (s) => {
      if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.computers', JSON.stringify(s))
    },
    [{ name: '', credential: mine }],
  )
  await page.goto('/')
  const it = (await computers(page)).first()
  await expect(it.locator('.device').first().locator('.label')).toHaveText('phone')
  await expect(it.locator('.device').first().locator('.tag')).toHaveText('this device')
  const pairer = device(it, desk.id)
  // Keep holds the focus as the confirmation opens; Escape keeps the device,
  // and gives the focus back to the way to revoke it.
  await pairer.getByRole('button', { name: /^Revoke/ }).click()
  await expect(pairer.locator('.confirm').getByRole('button', { name: 'Keep' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(pairer.locator('.confirm')).toHaveCount(0)
  await expect(pairer.getByRole('button', { name: /^Revoke/ })).toBeFocused()
  await pairer.getByRole('button', { name: /^Revoke/ }).click()
  await expect(pairer.locator('.confirm p')).toHaveText(
    `${desk.label} stops working at once, and so do the devices it paired: phone. This device was paired through it, so it goes too, and the page forgets localhost.`,
  )
  await pairer.locator('.confirm').getByRole('button', { name: 'Revoke' }).click()
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await expect(page.locator('.notice')).toHaveCount(0)
  expect(admitted()).not.toContain(desk.id)
  expect(admitted()).not.toContain(mine.id)
})

test('leaves the credentials to the terminal on a computer that does not manage them over HTTP', async ({ page }) => {
  const [c] = await paired(page)
  const asked: string[] = []
  page.on('request', (r) => new URL(r.url()).pathname.startsWith('/v2/credentials') && asked.push(r.url()))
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
  const it = (await computers(page)).first()
  await expect(it).toContainText(`This device: ${c?.label} · ${c?.id}`)
  await expect(it.locator('.devices')).toHaveCount(0)
  await expect(it.getByRole('button', { name: 'Pair another device' })).toHaveCount(0)
  await it.getByRole('button', { name: 'Forget this computer' }).click()
  await expect(it.locator('.confirm')).toContainText(`tmag auth revoke ${c?.id}`)
  expect(asked).toEqual([])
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
  const all = await computers(page)
  const first = all.first()
  const second = all.filter({ hasText: '/two/' })
  await first.getByText('Alerts off').click()
  const lines = (await first.locator('.alerts pre').textContent()) ?? ''
  const topic = /https:\/\/ntfy\.sh\/(\w+)'$/.exec(lines)?.[1] ?? ''
  expect(topic).toMatch(/^[0-9a-f]{32}$/)
  // Off may be either option missing: the lines set both, @tmag-alert to
  // what it names unless told otherwise.
  expect(lines).toBe(
    `set -g @tmag-alert blocked,finished\nset -g @tmag-notify 'curl -fsS -m 10 -H "Title: $TMAG_TITLE" -H "Click: ${origin}/#/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}" -d "$TMAG_MESSAGE" https://ntfy.sh/${topic}'`,
  )
  await expect(first.locator('.alerts')).toContainText(
    `Subscribe to ${topic} in the ntfy app, reload tmux's configuration, then run tmag notify to test.`,
  )
  await first.getByRole('button', { name: 'Copy the lines' }).click()
  await expect(page.locator('.snack-text')).toHaveText('Copied')
  expect(await copied(page)).toEqual([lines])
  // What the lines hold wraps: nothing on the screen scrolls sideways.
  for (const el of [page.locator('main.scroll'), first.locator('.alerts pre')])
    expect(await el.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)

  // Of the other computer, neither on nor off, its sessions in the link,
  // and the same topic: one subscription gets the alerts of both.
  await expect(second.locator('.alerts-row')).toContainText('Alerts')
  await expect(second).not.toContainText('Alerts on')
  await expect(second).not.toContainText('Alerts off')
  await second.locator('.alerts-row').click()
  await expect(second.locator('.alerts pre')).toContainText(
    `"Click: ${origin}/#/two/s/$TMAG_SESSION\${TMAG_REQUEST:+/r/$TMAG_REQUEST}"`,
  )
  await expect(second.locator('.alerts pre')).toContainText(`https://ntfy.sh/${topic}'`)

  // One that sends them says so, claiming no more of which than it says;
  // the page opened again keeps the topic, which the browser keeps.
  notify = true
  await page.reload()
  await expect(first.locator('.alerts-title')).toHaveText('Alerts on')
  await expect(first.locator('.alerts-what')).toHaveText('They go out while you are away from the terminal.')
  await expect(first.locator('.alerts pre')).toHaveCount(0)
  await second.locator('.alerts-row').click()
  await expect(second.locator('.alerts pre')).toContainText(`https://ntfy.sh/${topic}'`)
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
  // The title starts on the keyline of what follows it.
  const at = async (l: Locator) => (await l.boundingBox())?.x ?? Number.NaN
  expect(Math.abs((await at(title)) - (await at(page.locator('.lead'))))).toBeLessThan(1)
  // The title stands on the bar's row, as the inbox's does.
  expect(await title.evaluate((e) => !!e.closest('.head-row'))).toBe(true)
  await page.getByRole('button', { name: 'Copy the command' }).click()
  expect(await copied(page)).toEqual(['tmag auth pair phone'])

  // A link to another computer names it, and opens what it names once paired.
  await page.goto(`/#/two/s/${ops.session}`)
  await expect(page.getByRole('checkbox')).toBeChecked()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page.locator('header .name')).toHaveText('ops')
  await back(page)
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
  await expect(page.getByRole('alert')).toHaveText(
    'That code is wrong, used or expired: get another. If another computer made it, name that computer.',
  )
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
  const it = (await computers(page)).first()
  const revoke = device(it, tablet?.id ?? '-').getByRole('button', { name: 'Revoke tablet' })
  await expect(revoke).toBeEnabled()
  await it.getByRole('button', { name: 'Pair another device' }).click()
  await it.getByRole('textbox', { name: 'New device' }).fill('laptop')
  await revoke.click()
  const last = it.locator('.confirm').getByRole('button', { name: 'Revoke' })
  await expect(last).toBeEnabled()
  stopServe()
  await expect(it.locator('.devices')).toHaveClass(/stale/, { timeout: 20_000 })
  await expect(it.locator('.computer-state')).toContainText('Trying again…')
  await expect(last).toBeDisabled()
  await expect(it.getByRole('button', { name: 'Make a code' })).toBeDisabled()
  await it.locator('.confirm').getByRole('button', { name: 'Keep' }).click()
  await expect(revoke).toBeDisabled()
  await it.getByRole('button', { name: 'Cancel' }).click()
  await expect(it.getByRole('button', { name: 'Pair another device' })).toBeDisabled()
  startServe()
  await expect(it.locator('.devices')).not.toHaveClass(/stale/, { timeout: 20_000 })
  await expect(revoke).toBeEnabled()
  await expect(it.getByRole('button', { name: 'Pair another device' })).toBeEnabled()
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
  const it = (await computers(page)).first()
  await it.getByRole('button', { name: 'Pair another device' }).click()
  await it.getByRole('textbox', { name: 'New device' }).fill('tablet')
  await it.getByRole('button', { name: 'Make a code' }).click()
  await expect(it.locator('.invite .code')).toBeFocused()
  // As it expires, the focus the code held goes to the way to make
  // another, the one thing to do there.
  await expect(it.locator('.invite [role="status"]')).toHaveText('The code for tablet expired.', { timeout: 10_000 })
  const another = it.getByRole('button', { name: 'Make another' })
  await expect(another).toBeFocused()
  await expect(another).toHaveClass(/\bfilled\b/)
  await another.click()
  const label = it.getByRole('textbox', { name: 'New device' })
  await expect(label).toBeFocused()
  await expect(label).toHaveValue('tablet')
  await it.getByRole('button', { name: 'Make a code' }).click()
  await expect(it.locator('.invite .code')).toBeFocused()
  await page.waitForTimeout(1500)
  await expect(it.locator('.invite')).not.toContainText('expired')
  await it.getByRole('button', { name: 'Hide the code' }).click()
  await expect(it.getByRole('button', { name: 'Pair another device' })).toBeFocused()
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
  const all = await computers(page)
  const two = all.filter({ hasText: '/two/' })
  await two.getByRole('button', { name: 'Forget this computer' }).click()
  const confirm = two.locator('.confirm')
  await expect(confirm.getByRole('button', { name: 'Keep' })).toBeFocused()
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
  await expect(page.locator('.computer')).toHaveCount(1)
  await expect(all.first().locator('.computer-name')).toBeFocused()
  // Its credential is the person's to revoke there.
  expect(admitted('two')).toContain(second?.id)
  person(`tmag auth revoke ${second?.id}`, 'two')
})

test('pairs another device with another computer at the address that adds one', async ({ page, browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page, 'two')
  await page.goto('/')
  // A device paired with it tells the other one where to go, and what to name it.
  const two = (await computers(page)).first()
  await two.getByRole('button', { name: 'Pair another device' }).click()
  await two.getByRole('textbox', { name: 'New device' }).fill('laptop')
  await two.getByRole('button', { name: 'Make a code' }).click()
  await expect(two.locator('.invite')).toContainText(
    `Open ${origin}/#/add on it, name the computer two, and enter the code.`,
  )
  const code = ((await two.locator('.invite .code').textContent()) ?? '').trim()
  // There, the address that adds a computer means another one.
  const other = await browser.newContext()
  const there = await other.newPage()
  await there.goto(`${origin}/#/add`)
  await expect(there.getByRole('heading', { name: 'Pair this device' })).toBeVisible()
  await expect(there.getByRole('checkbox')).toBeChecked()
  await there.getByRole('textbox', { name: 'Name' }).fill('two')
  await there.getByRole('textbox', { name: 'Code' }).fill(code)
  await there.getByRole('button', { name: 'Pair' }).click()
  await expect(row(there, ops)).toBeVisible()
  await other.close()
  await expect(two.locator('.invite [role="status"]')).toHaveText('laptop is paired.')
  await two.getByRole('button', { name: 'Done' }).click()
  await expect(two.getByRole('button', { name: 'Pair another device' })).toBeFocused()
  // Beside another computer, adding one pairs the computer that serves the
  // page unless the person says it is another.
  await page.getByRole('link', { name: 'Add a computer' }).click()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveCount(0)
})

test('says when tmag serve is gone, and picks up where it was when it is back', async ({ page }) => {
  await paired(page)
  await open(page, api)
  await expect(page.locator('.turn').first()).toBeVisible()
  stopServe()
  await expect(page.locator('.bar-top .strip')).toContainText('Trying again…')
  startServe()
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
  await prompt(page, 'after the restart')
  await expect(page.locator('.reply').last()).toHaveText('answered: after the restart', { timeout: 15_000 })
})

test('says when tmag on the computer is older than the page needs', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.6.0', operations: undefined }),
  )
  await page.goto('/')
  await expect(page.locator('.row').first()).toBeVisible()
  await expect(page.locator('.bar-top .strip')).toHaveText(
    'tmag 0.6.0 on the computer is older than this page needs. Update it to 0.7.0 or later.',
  )
})

test('asks to pair again once the credential is revoked', async ({ page }) => {
  const [c] = await paired(page)
  await page.goto('/')
  await expect(page.locator('.row').first()).toBeVisible()
  person(`tmag auth revoke ${c?.id}`)
  await expect(page.locator('.notice')).toHaveText(
    'The computer no longer accepts this device: its credential was revoked or expired. Pair it again.',
  )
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
  await expect(row(page, api)).toBeVisible()
  await expect(row(page, ops)).toHaveCount(0)

  await computers(page)
  await page.getByRole('link', { name: 'Add a computer' }).click()
  // Beside the computer that serves the page, it can only be another,
  // named by the path the page reaches it at.
  await expect(page.getByRole('heading', { name: 'Add a computer' })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  const name = page.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /name/')
  await name.fill('Two')
  await expect(name).toHaveAccessibleDescription('The path this page reaches it at: /two/')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  // Paired, it goes back to the computers, and they to the inbox.
  await expect(page.locator('.computer')).toHaveCount(2)
  await back(page)
  // Each project says the computer it is on.
  await expect(page.getByRole('region', { name: 'ops' }).locator('.project-head .on')).toHaveText('two')
  await expect(page.getByRole('region', { name: 'api' }).locator('.project-head .on')).toHaveText('localhost')

  await tap(page, ops)
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await prompt(page, 'from the other computer')
  await expect(page.locator('.reply').last()).toHaveText('answered: from the other computer', { timeout: 15_000 })
  expect(said(ops)).toContain('from the other computer')

  // The first computer at a second address is the same computer.
  const before = serves('credentials') ? admitted() : []
  await page.goto('/#/add')
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  await page.getByRole('button', { name: 'Pair' }).click()
  if (serves('credentials')) {
    // The page revokes the credential it just made there.
    await expect(page.getByRole('alert')).toHaveText('That is localhost, which the page already works with.')
    await expect.poll(() => admitted()).toEqual(before)
  } else {
    await expect(page.getByRole('alert')).toContainText(
      'That is localhost, which the page already works with. On it, revoke the credential just made: tmag auth revoke ',
    )
  }

  await page.goto('/')
  const two = (await computers(page)).filter({ hasText: '/two/' })
  await two.getByRole('button', { name: 'Forget this computer' }).click()
  await two.getByRole('button', { name: 'Forget', exact: true }).click()
  await expect(page.locator('.computer')).toHaveCount(1)
  await back(page)
  await expect(row(page, ops)).toHaveCount(0)
  await expect(row(page, api)).toBeVisible()
})

test("keeps what lights under a mouse on a computer's keylines and its devices' hairlines", async ({ browser }) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  const { context, page, mine } = await desktop(browser)
  const other = mine && (await credentialBy(mine, 'tablet'))
  await page.goto('/')
  const it = (await computers(page)).first()
  const tablet = device(it, other?.id ?? '-')
  const revoke = tablet.getByRole('button', { name: 'Revoke tablet' })
  await expect(revoke).toBeVisible()
  await settled(revoke)
  const keylines = await keylinesOf(revoke)
  // A device's row spans the keylines, as the hairline between devices
  // does; the way to revoke it ends where they end, its word on the line
  // the row's words keep at its end.
  expect(onLine(await edgesOf(tablet), keylines)).toBe(true)
  const lit = await edgesOf(revoke)
  expect(Math.abs(lit.right - keylines.right)).toBeLessThan(0.5)
  const label = await edgesOf(tablet.locator('.label'))
  expect(label.left - keylines.left).toBeGreaterThanOrEqual(12)
  // Forget is a button as the ways to pair another device and to add a
  // computer are, its box on the keyline as theirs.
  const forget = it.getByRole('button', { name: 'Forget this computer' })
  await expect(forget).toHaveClass(/\btonal\b/)
  for (const b of [
    forget,
    it.getByRole('button', { name: 'Pair another device' }),
    page.getByRole('link', { name: 'Add a computer' }),
  ]) {
    expect(Math.abs((await edgesOf(b)).left - keylines.left)).toBeLessThan(0.5)
  }
  // Alerts are a row, washed on the keylines, its words where the devices' are.
  const alerts = it.locator('.alerts-row')
  await alerts.hover()
  const washed = await washOf(alerts, '::before')
  expect(washed.fill).toBe(await tint(page, '--hover'))
  expect(onLine(washed, keylines)).toBe(true)
  expect(Math.abs((await edgesOf(alerts.locator('.alerts-title'))).left - label.left)).toBeLessThan(0.5)
  await context.close()
})

test('says why it forgot a computer while it works with another', async ({ page }) => {
  const [, two] = await paired(page, '', 'two')
  await page.goto('/')
  await expect(row(page, ops)).toBeVisible()
  person(`tmag auth revoke ${two?.id}`, 'two')
  await expect(page.getByRole('alert')).toContainText(
    'The computer two no longer accepts this device: its credential was revoked or expired.',
    { timeout: 15_000 },
  )
  await expect(row(page, ops)).toHaveCount(0)
  await expect(row(page, api)).toBeVisible()
  await page.getByRole('link', { name: 'Pair it again' }).click()
  await expect(page.getByRole('heading', { name: 'Add a computer' })).toBeVisible()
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
  await expect(row(page, ops)).toBeVisible({ timeout: 15_000 })
  expect(failed).toBe(true)
  await expect(await computers(page)).toHaveCount(2)
})

test('offers only what the computer serves', async ({ page }) => {
  await paired(page)
  await page.route(
    (url) => url.pathname === '/v2/info',
    (route) => infoAs(route, { version: '0.7.0', operations: ['list', 'inspect', 'watch', 'read', 'request'] }),
  )
  await open(page, api)
  await expect(page.locator('.composer')).toHaveText('tmag has no way to prompt this session.')
})

test('goes on to what a link names once the computer it names is added', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  await expect(page.getByRole('heading', { name: 'Add a computer' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await expect(page.locator('header .name')).toHaveText('ops')
})

test('keeps the pairing a page made before it worked with several computers', async ({ page }) => {
  const c = await credential()
  await page.addInitScript((c) => {
    if (!localStorage.getItem('tmag.computers')) localStorage.setItem('tmag.credential', JSON.stringify(c))
  }, c)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('tmag.credential'))).toBeNull()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]').length)).toBe(1)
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
  // The notice in the bar says it; the list may say meanwhile that no
  // computer answers yet, as localhost tries again after its refusal.
  const notice = page.locator('.strip[role="alert"]')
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
  await expect(row(page, api)).toHaveCount(1)
  await expect(await computers(page)).toHaveCount(1)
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
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]').length))
    .toBe(2)
  await page.goto('/')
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
  const kept = await page.evaluate(() => localStorage.getItem('tmag.computers') ?? '')
  expect(kept).not.toContain(made[0])
  // The person revokes it among the devices of the computer the page kept.
  await page.goto('/')
  const it = (await computers(page)).first()
  await device(it, made[0] ?? '-')
    .getByRole('button', { name: /^Revoke/ })
    .click()
  await it.locator('.confirm').getByRole('button', { name: 'Revoke' }).click()
  await expect(page.locator('.snack-text')).toContainText('Revoked')
  expect(admitted()).toEqual(before)
})

test('tells what became of the credential made at another address of a computer, though the person left', async ({
  page,
}) => {
  test.skip(!serves('credentials'), 'tmag manages credentials over HTTP after 0.8.0')
  await paired(page)
  let answer: () => void = () => {}
  const held = new Promise<void>((go) => {
    answer = go
  })
  await page.route(
    (url) => url.pathname === '/again/v2/credentials/revoke',
    async (route) => {
      await held
      await route.fulfill({
        status: 503,
        json: { schema: 'tmag/http/v2', error: { code: 'authorization_unavailable', message: 'not now' } },
      })
    },
  )
  await page.goto('/')
  await computers(page)
  await page.getByRole('link', { name: 'Add a computer' }).click()
  await page.getByRole('textbox', { name: 'Name' }).fill('again')
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode())
  const revoking = page.waitForRequest((r) => new URL(r.url()).pathname === '/again/v2/credentials/revoke')
  await page.getByRole('button', { name: 'Pair' }).click()
  await revoking
  // The person leaves while the revocation is on its way.
  await back(page)
  await expect(page.getByRole('heading', { name: 'Computers' })).toBeVisible()
  answer()
  await expect(page.getByRole('alert')).toContainText(
    'That is localhost, which the page already works with. If its devices under Computers still list the credential just made, ',
  )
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
  await expect(page.getByRole('alert')).toContainText('That is localhost, which the page already works with.')
  await expect(row(page, api)).toHaveCount(1)
  await expect(await computers(page)).toHaveCount(1)
  if (serves('credentials')) {
    // The credential of the address it forgot is revoked, by what the kept one said.
    await expect(page.getByRole('alert')).not.toContainText('tmag auth revoke')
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
  await expect(page.locator('main .empty')).toHaveText("tmag on this computer does not read a session's turns.")
  expect(reads).toEqual([])
})

test('forgets where a link went once the person leaves adding its computer', async ({ page }) => {
  await paired(page)
  await page.goto(`/#/two/s/${ops.session}`)
  await page.getByRole('button', { name: 'Add it' }).click()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('two')
  // Back goes to the link it came from, and on to the sessions.
  await back(page)
  await expect(page.getByRole('button', { name: 'Add it' })).toBeVisible()
  await back(page)
  await computers(page)
  await page.getByRole('link', { name: 'Add a computer' }).click()
  await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('')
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
  await page.getByRole('textbox', { name: 'Code' }).fill(pairingCode('two'))
  await page.getByRole('button', { name: 'Pair' }).click()
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tmag.computers') ?? '[]').length))
    .toBe(2)
  await back(page)
  await expect(page).toHaveURL(new RegExp(`#/two/s/${ops.session}$`))
  await back(page)
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible()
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
  // A failure that is not the network's is said plainly at once, on a tint
  // of a failure's red.
  const strip = page.locator('.bar-top .strip')
  await expect(strip).toContainText('does not say which computer it is')
  const look = await strip.evaluate((e) => {
    const probe = document.body.appendChild(document.createElement('div'))
    probe.style.background = 'color-mix(in srgb, rgb(211 47 47) 8%, transparent)'
    const tint = getComputedStyle(probe).backgroundColor
    probe.remove()
    return {
      fill: getComputedStyle(e).backgroundColor,
      tint,
      color: getComputedStyle(e).color,
      text: getComputedStyle(document.body).color,
    }
  })
  expect(look.fill).toBe(look.tint)
  expect(look.color).toBe(look.text)
  await expect(page.locator('li.row:not(.skeleton)')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'New agent', exact: true })).toHaveCount(0)
  await open(page, api)
  await expect(page.locator('main .empty')).toContainText('does not say which computer it is')
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveCount(0)
})

test('says once, in the bar, that a computer stopped answering, and shows its sessions as they were', async ({
  page,
}) => {
  await paired(page)
  await open(page, api)
  await prompt(page, 'block')
  await expect(page.locator('.card')).toBeVisible()
  await back(page)
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    // The bar says it, under its title row and over the inbox, in a quiet
    // line at a caption's size, as the line under a title is.
    const strip = page.locator('.bar-top .strip')
    await expect(strip).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    const look = await strip.evaluate((e) => {
      const s = getComputedStyle(e)
      const text = e.querySelector('.notice-text')?.getBoundingClientRect().height ?? 0
      return { font: s.fontSize, line: Number.parseFloat(s.lineHeight), text, color: s.color }
    })
    expect(look.font).toBe('13px')
    expect(look.text).toBeLessThanOrEqual(look.line + 1)
    const title = await page.locator('.bar-top .head-row').boundingBox()
    const box = await strip.boundingBox()
    const views = await page.locator('main .section').first().boundingBox()
    expect(box?.y ?? 0).toBeGreaterThanOrEqual((title?.y ?? 0) + (title?.height ?? 0))
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(views?.y ?? 0)
    // The rows say as of when, dimmed, and nothing else says it.
    await expect(row(page, api)).toHaveClass(/stale/)
    await expect(row(page, api).locator('.when')).toHaveText(/^as of \d\d:\d\d$/)
    await expect(page.getByText(silence)).toHaveCount(1)
    await expect(page.locator('main .notice')).toHaveCount(0)
    // In its session, the line under its title says as of when, and its
    // card, its turns read before and its message box say nothing of it.
    await tap(page, api)
    await expect(page.locator('header .meta')).toHaveText(/^asks permission · as of \d\d:\d\d · Claude Code$/)
    await expect(page.locator('.turn').first()).toBeVisible()
    await expect(page.locator('.card').getByRole('button', { name: 'Allow' })).toBeDisabled()
    await expect(strip).toHaveText('The computer does not answer. Trying again…')
    expect(await page.locator('header .meta').evaluate((e) => getComputedStyle(e).color)).toBe(look.color)
    await expect(page.getByText(silence)).toHaveCount(1)
  } finally {
    startServe()
  }
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.locator('header .meta')).toHaveText(/^asks permission · (now|\d+m) · Claude Code$/)
  await page.locator('.card').getByRole('button', { name: 'Allow' }).click()
  await expect.poll(() => said(api).at(-1)).toBe('hook:allow')
  await back(page)
  await expect(row(page, api)).not.toHaveClass(/stale/)
})

test('says plainly that a computer has not answered once it has not for 30 s, on whichever screen shows it', async ({
  page,
}) => {
  await page.clock.install()
  await paired(page)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    const strip = page.locator('.bar-top .strip')
    await expect(strip).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    await page.clock.fastForward(31_000)
    const plain = /^localhost has not answered since \d\d:\d\d\. Trying again…$/
    await expect(strip).toHaveText(plain)
    await expect(strip).toHaveClass(/danger/)
    // The session's bar says it as plainly as the inbox's did.
    await tap(page, api)
    await expect(page.locator('header .name')).toHaveText('api')
    await expect(strip).toHaveText(plain, { timeout: 2_000 })
  } finally {
    startServe()
  }
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
})

test('says the turns of a session show once its computer answers, which it has not since the page opened', async ({
  page,
}) => {
  await paired(page)
  const refused = (url: URL) => url.pathname.startsWith('/v2/')
  await page.route(refused, (route) => route.abort('failed'))
  await open(page, api)
  await expect(page.locator('.bar-top .strip')).toHaveText('The computer does not answer. Trying again…', {
    timeout: 20_000,
  })
  // Nothing is read while the session is not known: the timeline says when
  // its turns show, quietly, and nothing runs.
  const waits = page.locator('.timeline .state', { hasText: 'Its turns show' })
  await expect(waits).toHaveText('Its turns show once localhost answers.')
  await expect(waits).not.toHaveClass(/state-loading/)
  await expect(page.locator('main .dots')).toHaveCount(0)
  await expect(page.getByText('Reading its turns…')).toHaveCount(0)
  await page.unroute(refused)
  // Once it answers and shows the session, its turns are read.
  await expect(page.locator('header .name')).toHaveText('api', { timeout: 20_000 })
  await expect(page.locator('.turn').first().or(page.getByText('No turns yet.'))).toBeVisible()
  await expect(waits).toHaveCount(0)
  await expect(page.locator('.strip')).toHaveCount(0)
})

test("says on the computers' screen in the computer's own row that it does not answer, and in no strip", async ({
  page,
}) => {
  await paired(page)
  await page.goto('/')
  await expect(row(page, api)).toBeVisible()
  stopServe()
  try {
    const strip = page.locator('.bar-top .strip')
    await expect(strip).toHaveText('The computer does not answer. Trying again…', { timeout: 20_000 })
    const it = (await computers(page)).first()
    await expect(it.locator('.computer-state')).toHaveText('The computer does not answer. Trying again…')
    await expect(strip).toHaveCount(0)
    await expect(page.getByText(silence)).toHaveCount(1)
    // Beside the sessions, the list's bar still speaks for the list.
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.locator('.pane.list .bar-top .strip')).toHaveText('The computer does not answer. Trying again…')
    await expect(page.locator('.pane.detail .strip')).toHaveCount(0)
  } finally {
    startServe()
  }
  await expect(page.locator('.strip')).toHaveCount(0, { timeout: 20_000 })
})
