import './Computers.css'
import type { ComponentChildren } from 'preact'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { alertLine, notifyLine, ourTopic } from '../alerts'
import { Failure } from '../api'
import type { Computer } from '../computer'
import { type Device, minimum } from '../contract'
import { about, beside, cascade, grouped, joined, left, type Made, ordered, paired, revoked } from '../devices'
import { explain, lost } from '../explain'
import { hash } from '../route'
import { computers, forget, now, title } from '../store'
import { Check, Down, Plus } from './icons'
import { Button } from './kit/Button'
import { CodeBlock } from './kit/CodeBlock'
import { Confirm, useRefocus } from './kit/Confirm'
import { useSecond } from './kit/clock'
import { cls } from './kit/cls'
import { Fold } from './kit/Fold'
import { focusOn, nowhere } from './kit/focus'
import { Notice } from './kit/Notice'
import { Paper } from './kit/Paper'
import { Header, Screen, Scroll } from './kit/Screen'
import { say } from './kit/Snackbar'
import { Tag } from './kit/Tag'
import { wide } from './wide'

// Computers are those this device works with: how each answers and where
// the page reaches it, the devices each admits, this one among them, which
// the person pairs and revokes there where it serves its credentials, its
// alerts, and the way to forget it; then the way to add another.
export function Computers() {
  return (
    <Screen class="computers" header={<Header title="Computers" up={!wide.value} />}>
      <Scroll>
        {computers.value.map((c) => (
          <Machine key={c.name} c={c} />
        ))}
        <div class="computers-end">
          <Button href={hash({ name: 'add' })}>
            <Plus />
            Add a computer
          </Button>
          <p class="version">tmag-client {import.meta.env.VERSION}</p>
        </div>
      </Scroll>
    </Screen>
  )
}

// state says how a computer answers: that it does, and with which tmag;
// that its tmag is older than the page needs; that it fails, and why; or
// that the page connects to it.
function state(c: Computer): { text: string; tone: 'ok' | 'wait' | 'bad' } {
  const p = c.problem.value
  const version = c.info.value?.version
  if (c.live.value && c.outdated.value)
    return {
      text: `tmag ${c.outdated.value} is older than this page needs: update it to ${minimum} or later.`,
      tone: 'bad',
    }
  if (c.live.value) return { text: version ? `Connected · tmag ${version}` : 'Connected', tone: 'ok' }
  if (p) return { text: `${explain(p)} Trying again…`, tone: 'bad' }
  return { text: 'Connecting…', tone: 'wait' }
}

// ended ends a sentence that tmag's words close, as its messages have no
// stop of their own, for the sentence that follows it.
const ended = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)

// leave forgets a computer. Where the focus was in its section, it goes on
// to the computer beside it, if the page works with another.
function leave(c: Computer, within: Element | null) {
  const section = within?.closest('.computer')
  if (section && (section.contains(document.activeElement) || nowhere())) {
    const after = section.nextElementSibling
    const next = after?.matches('.computer') ? after : section.previousElementSibling
    focusOn(next?.querySelector('.computer-name'))
  }
  forget(c)
}

// Machine is one computer: its name, how it answers and where the page
// reaches it; the devices it admits where it serves its credentials, read
// when it shows and again once its watch delivers, else the credential this
// device holds there; its alerts; and the way to forget it.
function Machine({ c }: { c: Computer }) {
  const s = state(c)
  const manages = c.can('credentials')
  const live = c.live.value
  const name = useId()
  useEffect(() => {
    if (manages && live) c.loadDevices()
  }, [c, manages, live])
  return (
    <section class="computer" aria-labelledby={name}>
      <h2 class="computer-name" id={name} tabIndex={-1}>
        {title(c)}
      </h2>
      <p class="computer-state">
        <span class={cls('light', s.tone)} aria-hidden="true" />
        {s.text}
      </p>
      <p class="computer-address">{c.name ? `/${c.name}/` : location.host}</p>
      {manages ? <Devices c={c} /> : <ThisDevice c={c} />}
      <Alerts c={c} />
      <Forget c={c} manages={manages} />
    </section>
  )
}

// ThisDevice is the credential this device holds on a computer that does
// not serve its credentials, or has not said yet what it serves, with the id
// tmag auth names it by there; one that said so pairs and revokes devices in
// its terminal only.
function ThisDevice({ c }: { c: Computer }) {
  return (
    <div class="part">
      <p class="this-device">
        This device: {c.credential.label} ·&nbsp;<span class="id">{c.credential.id}</span>
      </p>
      {c.info.value && (
        <p class="part-note">
          Its devices are paired and revoked in its terminal, with <code>tmag auth</code>.
        </p>
      )}
    </div>
  )
}

// fresh says whether the devices shown were read since a count of reads
// begun was taken.
const fresh = (read: { began?: number }, after: number) => (read.began ?? 0) > after

// Devices are the credentials a computer admits, this device's first, the
// way to pair another under them, and last the ids tmag auth names them by,
// where the person asks for them; each other one the person revokes, once
// they confirmed what goes with it: the devices it paired, named once the
// devices read again since they asked showed, and until then any; and this
// one where it descends from it, which the page then forgets the computer
// for. What tmag revoked is what its receipt says.
function Devices({ c }: { c: Computer }) {
  const read = c.devices.value
  // The device the person asks to revoke, and how many reads began before they asked.
  const [asking, setAsking] = useState<{ id: string; after: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const part = useRef<HTMLDivElement>(null)
  const mine = c.credential.id
  const all = read.value
  // What a computer that does not answer admits shows as it was last read,
  // with nothing to do on it; its state above says why.
  const live = c.live.value
  if (!all) {
    // A computer that does not answer says why above, and is read once it does.
    if (!live) return null
    return (
      <div class="part">
        <h3 class="group-name">Devices</h3>
        {read.error ? (
          <Notice tone="danger" role="status">
            {explain(read.error)}
          </Notice>
        ) : (
          <div class="device-bones" aria-busy="true">
            <span class="hidden">Reading the devices it admits…</span>
            <span class="bone" />
            <span class="bone short" />
          </div>
        )}
      </div>
    )
  }

  // revoke revokes a device of those the list shows the way to revoke, and
  // the devices it paired. The focus its confirmation held goes on to one
  // of them that stays, or to the way to pair another; to the computer
  // beside this one where this device went too.
  async function revoke(d: Device, revocable: readonly Device[]) {
    setBusy(true)
    try {
      const doc = await c.revoke(d.id)
      if (doc.revoked === mine || doc.paired.includes(mine)) {
        leave(c, part.current)
        return
      }
      if (part.current?.contains(document.activeElement) || nowhere()) {
        const next = beside(revocable, d.id, new Set([doc.revoked, ...doc.paired]))
        focusOn(
          part.current?.querySelector(next ? `[data-id="${CSS.escape(next.id)}"] .revoke` : '.invite [data-lead]'),
        )
      }
      setAsking(null)
      say(revoked(d.label, doc.paired.length))
    } catch (e) {
      if (!computers.value.includes(c)) return
      // What a lost answer did, the devices read again show.
      c.loadDevices()
      say(
        e instanceof Failure && lost(e)
          ? `The computer did not say whether it revoked ${d.label}: the list shows what it admits now.`
          : `Not revoked: ${explain(e)}`,
        true,
      )
    } finally {
      setBusy(false)
    }
  }

  const rows = ordered(all, mine)
  const revocable = rows.filter((d) => d.id !== mine)
  const goes = asking ? paired(all, asking.id) : []
  const known = !!asking && fresh(read, asking.after)
  return (
    <div class="part" ref={part}>
      <h3 class="group-name">Devices</h3>
      {read.error && (
        <Notice tone="danger" role="status">
          Not read again: {explain(read.error)}
        </Notice>
      )}
      <ul class={cls('list devices', !live && 'stale')} aria-label={`Devices ${title(c)} admits`}>
        {rows.map((d) => (
          <DeviceRow
            key={d.id}
            d={d}
            all={all}
            mine={mine}
            live={live}
            ask={() => {
              setAsking({ id: d.id, after: c.begun })
              c.loadDevices()
            }}
            confirm={
              asking?.id === d.id && (
                <Confirm
                  yes="Revoke"
                  can={live}
                  busy={busy}
                  keep={() => setAsking(null)}
                  go={() => void revoke(d, revocable)}
                >
                  {d.label} stops working at once{cascade(known, goes, ', and so do')}.
                  {goes.some((x) => x.id === mine) &&
                    ` This device was paired through it, so it goes too, and the page forgets ${title(c)}.`}
                </Confirm>
              )
            }
          />
        ))}
      </ul>
      <Invite c={c} />
      <Ids rows={rows} mine={mine} />
    </div>
  )
}

// DeviceRow is a device a computer admits: its label, this device marked;
// when it was paired and by which; and for another device the way to
// revoke it, whose confirmation shows under it while the person asks.
function DeviceRow({
  d,
  all,
  mine,
  live,
  ask,
  confirm,
}: {
  d: Device
  all: readonly Device[]
  mine: string
  live: boolean
  ask: () => void
  confirm: ComponentChildren
}) {
  const row = useRef<HTMLLIElement>(null)
  useRefocus(!!confirm, row, '.revoke')
  return (
    <li class="device" ref={row} data-id={d.id}>
      <div class="device-row">
        <div class="device-what">
          <p class="device-line">
            <span class="label">{d.label}</span>
            {d.id === mine && <Tag>this device</Tag>}
          </p>
          <p class="device-about">{about(d, all, now.value)}</p>
        </div>
        {d.id !== mine && (
          <Button
            kind="neutral"
            class="revoke"
            aria-label={`Revoke ${d.label}`}
            hidden={!!confirm}
            disabled={!live}
            onClick={ask}
          >
            Revoke
          </Button>
        )}
      </div>
      {confirm}
    </li>
  )
}

// Ids are what tmag auth names the devices by in the terminal, in the order
// the list shows them: the person asks for them where they need one, to
// revoke a device there, or to find the one a notice names.
function Ids({ rows, mine }: { rows: readonly Device[]; mine: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div class="ids">
      <button class="disclose" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>
          Ids for <code>tmag auth</code>
        </span>
        <Down />
      </button>
      {open && (
        <Fold>
          <dl>
            {rows.map((d) => (
              <div class="id-row" key={d.id}>
                <dt>
                  {d.label}
                  {d.id === mine && <span class="mine"> · this device</span>}
                </dt>
                <dd class="id">{d.id}</dd>
              </div>
            ))}
          </dl>
        </Fold>
      )}
    </div>
  )
}

// Invite pairs another device with a computer: the person names it, and
// the page shows the code the computer made for it, how to use it and how
// long it lasts. While the code shows, the devices are read every two
// seconds, until the device that used it shows. A code that expired says
// so, and the devices are still read, since a phone may have slept through
// its use.
function Invite({ c }: { c: Computer }) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [made, setMade] = useState<Made | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const part = useRef<HTMLDivElement>(null)
  const ids = useId()
  const used = made && joined(made, c.devices.value.value ?? [], c.credential.id)
  const waiting = !!made && !used
  const at = useSecond(waiting)
  const expired = !!made && !used && Date.parse(made.expires) <= at
  const step = used ? 'used' : expired ? 'expired' : made ? 'made' : open ? 'form' : 'closed'
  useEffect(() => {
    if (!waiting) return
    const again = setInterval(() => document.hidden || c.loadDevices(), 2000)
    return () => clearInterval(again)
  }, [c, waiting])
  // What leads each step takes the focus: the field as the form opens and
  // the code as it shows, which the person asked for; what follows a code
  // used or expired, and the way to pair another once the person is done,
  // where the step before left the focus nowhere.
  const was = useRef(step)
  useLayoutEffect(() => {
    if (was.current === step) return
    was.current = step
    if (step === 'form' || step === 'made' || nowhere()) focusOn(part.current?.querySelector('[data-lead]'))
  }, [step])

  async function make(e: Event) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const p = await c.invite(label.trim())
      setMade({ ...p, label: label.trim() })
    } catch (err) {
      if (computers.value.includes(c)) setError(explain(err))
    } finally {
      setBusy(false)
    }
  }
  const done = () => {
    setMade(null)
    setOpen(false)
    setLabel('')
  }

  const until = made && new Date(made.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return (
    <div class={cls('invite', (open || made) && 'open')} ref={part}>
      {used ? (
        <>
          <p class="invite-said" role="status">
            <Check />
            {used.label} is paired.
          </p>
          <div class="actions">
            <Button data-lead onClick={done}>
              Done
            </Button>
          </div>
        </>
      ) : made && expired ? (
        <>
          <p class="invite-said" role="status">
            The code for {made.label} expired.
          </p>
          <div class="actions">
            <Button onClick={done}>Cancel</Button>
            <Button kind="filled" data-lead onClick={() => setMade(null)}>
              Make another
            </Button>
          </div>
        </>
      ) : made ? (
        <>
          <Paper depth={2} class="code-paper">
            <p class="group-name">Code for {made.label}</p>
            <p class="code" data-lead tabIndex={-1}>
              {grouped(made.code)}
            </p>
            <Validity made={made} at={at} />
            <p class="until">Works once, until {until}</p>
          </Paper>
          <p class="invite-how">
            {c.name
              ? `Open ${location.origin}/#/add on it, name the computer ${c.name}, and enter the code.`
              : `Open ${location.origin} on it and enter the code.`}
          </p>
          <div class="actions">
            <Button onClick={done}>Hide the code</Button>
          </div>
        </>
      ) : open ? (
        <form class="invite-form" onSubmit={make}>
          <div class="form-field">
            <label class="group-name" for={`${ids}-label`}>
              New device
            </label>
            <input
              id={`${ids}-label`}
              class="field"
              data-lead
              placeholder="Tablet, laptop…"
              maxLength={128}
              required
              aria-describedby={`${ids}-hint`}
              value={label}
              onInput={(e) => setLabel(e.currentTarget.value)}
            />
            <p class="field-hint" id={`${ids}-hint`}>
              A new code cancels any unused one, also one made with <code>tmag auth pair</code>.
            </p>
          </div>
          {error && (
            <Notice tone="danger" role="alert">
              {error}
            </Notice>
          )}
          <div class="actions">
            <Button onClick={done}>Cancel</Button>
            <Button kind="filled" type="submit" aria-disabled={busy} disabled={!label.trim() || !c.live.value}>
              Make a code
            </Button>
          </div>
        </form>
      ) : (
        <Button data-lead disabled={!c.live.value} onClick={() => setOpen(true)}>
          <Plus />
          Pair another device
        </Button>
      )}
    </div>
  )
}

// Validity is how much of a code's life is left, as a bar in the accent
// that runs down as it does.
function Validity({ made, at }: { made: Made; at: number }) {
  const bar = useRef<HTMLSpanElement>(null)
  const share = left(made, at)
  useLayoutEffect(() => {
    bar.current?.style.setProperty('--left', String(share))
  }, [share])
  return (
    <span class="validity" aria-hidden="true">
      <span class="validity-left" ref={bar} />
    </span>
  )
}

// Alerts say whether tmag on a computer alerts the person away from the
// terminal, where it says, claiming no more than it says: that it runs
// @tmag-notify for what @tmag-alert names, not what that is. Where it says
// they are off, either may be missing, and where it does not say, as an
// older tmag, neither is known: the lines it gives then set both, the alerts
// to those the plugin names unless told otherwise, sent to the person's
// phone through ntfy, to the topic of every computer's alerts. A computer
// that does not say which it is serves nothing, this included.
function Alerts({ c }: { c: Computer }) {
  const [open, setOpen] = useState(false)
  const info = c.info.value
  if (!info?.instance) return null
  if (info.notify) {
    return (
      <div class="part alerts">
        <p class="alerts-title">Alerts on</p>
        <p class="alerts-what">They go out while you are away from the terminal.</p>
      </div>
    )
  }
  const topic = ourTopic()
  return (
    <div class="part alerts">
      <button class="alerts-row" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="alerts-text">
          <span class="alerts-title">{info.notify === false ? 'Alerts off' : 'Alerts'}</span>
          <span class="alerts-what">Send them to your phone with ntfy</span>
        </span>
        <Down />
      </button>
      {open && (
        <Fold>
          <div class="alerts-how">
            <p>
              Add these lines to <code>~/.tmux.conf</code> on {title(c)}:
            </p>
            <CodeBlock
              lang="tmux"
              what="the lines"
              code={`${alertLine}\n${notifyLine(location.origin, c.name, topic)}`}
            />
            <p>
              Subscribe to <code class="topic">{topic}</code> in the ntfy app, reload tmux's configuration, then run{' '}
              <code>tmag notify</code> to test.
            </p>
          </div>
        </Fold>
      )}
    </div>
  )
}

// Forget drops a computer from the page. One that serves its credentials
// revokes this device's first, with the devices it paired, which the
// confirmation names as the devices read again when it opens show; one that
// does not, or that could not, leaves that to the person, in the terminal
// there, and says why it could not as it does.
function Forget({ c, manages }: { c: Computer; manages: boolean }) {
  // How many reads began before the person asked to forget, while they ask.
  const [asking, setAsking] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const id = c.credential.id
  const part = useRef<HTMLDivElement>(null)
  useRefocus(asking !== null, part, '.forget')
  async function confirm() {
    if (!manages || failed) {
      leave(c, part.current)
      return
    }
    setBusy(true)
    try {
      await c.revoke(id)
      leave(c, part.current)
    } catch (e) {
      // A computer that no longer admits this device is forgotten already.
      if (!computers.value.includes(c)) return
      const unknown = e instanceof Failure && lost(e)
      // One that revoked it says so to the devices read again: it forgets this device.
      if (unknown) c.loadDevices()
      setFailed(
        unknown
          ? 'The computer did not say whether it revoked this device.'
          : `It did not revoke this device: ${ended(explain(e))}`,
      )
      setBusy(false)
    }
  }
  const read = c.devices.value
  const going = paired(read.value ?? [], id)
  const known = asking !== null && !!read.value && fresh(read, asking)
  return (
    <div class="forget-part" ref={part}>
      <Button
        kind="neutral"
        class="forget"
        hidden={asking !== null}
        onClick={() => {
          setAsking(c.begun)
          if (manages) c.loadDevices()
        }}
      >
        Forget this computer
      </Button>
      {asking !== null && (
        <Confirm
          yes={failed ? 'Forget anyway' : 'Forget'}
          can
          busy={busy}
          keep={() => {
            setAsking(null)
            setFailed('')
          }}
          go={() => void confirm()}
        >
          {failed ? (
            <>
              <span role="alert">{failed}</span> Forget it anyway? Then, if <code>tmag auth list</code> there still
              lists it, revoke it with <code>tmag auth revoke {id}</code>
            </>
          ) : manages ? (
            <>
              The page forgets {title(c)}, which stops admitting this device{cascade(known, going, ', and')}.
            </>
          ) : (
            <>
              The page forgets {title(c)} and its credential. Revoke it on that computer with{' '}
              <code>tmag auth revoke {id}</code>
            </>
          )}
        </Confirm>
      )}
    </div>
  )
}
