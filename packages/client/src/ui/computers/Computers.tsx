import './computers.css'
import type { ComponentChildren } from 'preact'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { alertLine, notifyLine, ourTopic } from '../../alerts'
import { Failure } from '../../api'
import type { Computer } from '../../computer'
import { type Device, minimum } from '../../contract'
import { about, beside, cascade, grouped, joined, left, type Made, ordered, paired, revoked } from '../../devices'
import { explain, lost } from '../../explain'
import { back, computers, forget, now, title } from '../../store'
import { asOf } from '../../view'
import { Button } from '../kit/Button'
import { useSecond } from '../kit/clock'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { focusOn, nowhere } from '../kit/focus'
import { Icon } from '../kit/Icon'
import { Sheet } from '../kit/Sheet'
import { say } from '../kit/say'
import { Ask, useRefocus } from './Ask'
import { Code } from './Code'
import { PairForm } from './PairForm'

export { Missing, Nameless } from './Missing'
export { Notices } from './Notices'
export { Pair, PairSheet } from './Pair'

// ComputersSheet is what this device works with, over the page: each
// computer, whether it answers and with which tmag, and the way to forget
// it; adding another, in place, as a device is paired: the way to add one
// unfolds into the form and folds back out of it, each time into a form of
// its own, though the last still folds away; the devices each admits,
// this one among them, which the person pairs and revokes there where it
// serves its credentials; and the lines that send each one's alerts.
export function ComputersSheet() {
  const all = computers.value
  const several = all.length > 1
  const [adding, setAdding] = useState(false)
  // How many times the person opened the form, which names each one.
  const [opened, setOpened] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const was = useRef(adding)
  // Once the form closes, the focus it held goes back to the way to add one.
  useLayoutEffect(() => {
    if (was.current && !adding && nowhere()) focusOn(add.current)
    was.current = adding
  }, [adding])
  return (
    <Sheet title="Computers" onClose={back} class="cs">
      <h3 class="sh-sec">Computers</h3>
      <div class="cpart">
        <ul class="cgroup" ref={list} aria-label="Computers">
          {all.map((c) => (
            <Machine key={c.name} c={c} />
          ))}
        </ul>
        <div class="adds">
          <Fold open={!adding}>
            <Button
              size="sm"
              icon="plus"
              ref={add}
              onClick={() => {
                setOpened((n) => n + 1)
                setAdding(true)
              }}
            >
              Add computer
            </Button>
          </Fold>
          <Fold open={adding} class="adds-box">
            <PairForm
              key={opened}
              begun="inline"
              cancel={() => setAdding(false)}
              done={(c) => {
                setAdding(false)
                focusOn(list.current?.querySelector(`[data-name="${CSS.escape(c.name)}"] .crow-t`))
              }}
            />
          </Fold>
        </div>
      </div>
      {all.map((c) => (
        <Access key={c.name} c={c} several={several} />
      ))}
      <Alerts all={all} />
      <p class="cs-version">tmag-client {import.meta.env.VERSION}</p>
    </Sheet>
  )
}

// Facts is a line of short facts, which wraps between them, never inside one.
const Facts = ({ list }: { list: ComponentChildren[] }) => (
  <span class="crow-s">
    {list.flatMap((f, i) => [
      i > 0 ? ' · ' : null,
      // biome-ignore lint/suspicious/noArrayIndexKey: facts keep their places
      <span key={i}>{f}</span>,
    ])}
  </span>
)

// A failure that says only that nothing answered, which passes as the
// network comes back.
const unanswered = (p: Error) =>
  p instanceof Failure && (p.code === 'network' || (p.code === 'http' && (p.status === 0 || p.status >= 500)))

// state says how a computer answers: that it does, with which tmag and how
// many sessions, and what updating it brings where it is too old for the
// page or reads no changes; that it does not, since when, and why where
// that is not the network; or that the page connects to it. Where the page
// reaches it is the last fact.
function state(c: Computer): { facts: ComponentChildren[]; why?: string } {
  const p = c.problem.value
  const version = c.info.value?.version
  const at = <span class="mono">{c.name ? `/${c.name}/` : location.host}</span>
  if (c.live.value) {
    const n = c.view.value.sessions.size
    const update = c.outdated.value
      ? `older than this page needs: update it to ${minimum} or later`
      : c.info.value?.instance && !c.can('changes')
        ? 'update to use Changes'
        : ''
    return {
      facts: [
        'online',
        ...(version ? [`tmag ${version}`] : []),
        `${n} session${n === 1 ? '' : 's'}`,
        at,
        ...(update ? [<b key="update">{update}</b>] : []),
      ],
    }
  }
  if (p) {
    const heard = c.heard.value
    return {
      facts: ['not answering', 'trying again…', ...(heard ? [asOf(heard)] : []), at],
      ...(unanswered(p) ? {} : { why: explain(p) }),
    }
  }
  return { facts: ['connecting…', at] }
}

// ended ends a sentence that tmag's words close, as its messages have no
// stop of their own, for the sentence that follows it.
const ended = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)

// fresh says whether the devices shown were read since a count of reads
// begun was taken.
const fresh = (read: { began?: number }, after: number) => (read.began ?? 0) > after

// leave forgets a computer. Where the focus was in the sheet, it goes on to
// the computer beside it, if the page works with another.
function leave(c: Computer) {
  const row = document.querySelector(`.cs .comp[data-name="${CSS.escape(c.name)}"]`)
  const sheet = row?.closest('.sheet')
  if (row && (sheet?.contains(document.activeElement) || nowhere())) {
    const after = row.nextElementSibling ?? row.previousElementSibling
    focusOn(after?.querySelector('.crow-t'))
  }
  forget(c)
}

// Machine is one computer: whether it answers, with which tmag, how many
// sessions it runs and where the page reaches it; and the way to forget it.
// One that serves its credentials revokes this device's first, with the
// devices it paired, which the confirmation names as the devices read again
// when it opens show; one that does not, or that could not, leaves that to
// the person, in the terminal there, and says why it could not as it does.
function Machine({ c }: { c: Computer }) {
  const s = state(c)
  const manages = c.can('credentials')
  // How many reads began before the person asked to forget, while they ask.
  const [asking, setAsking] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const id = c.credential.id
  const row = useRef<HTMLLIElement>(null)
  useRefocus(asking !== null, row, '.forget')
  async function confirm() {
    if (!manages || failed) {
      leave(c)
      return
    }
    setBusy(true)
    try {
      await c.revoke(id)
      leave(c)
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
  const name = title(c)
  return (
    <li class="crow comp" ref={row} data-name={c.name}>
      <span class="crow-main">
        <span class="crow-t" tabIndex={-1}>
          <span class={cls('hdot', !c.live.value && 'is-off')} aria-hidden="true" />
          {name}
        </span>
        <Facts list={s.facts} />
        {s.why && <span class="crow-why">{ended(s.why)}</span>}
      </span>
      <Button
        size="sm"
        class="forget"
        aria-label={`Forget ${name}`}
        hidden={asking !== null}
        onClick={() => {
          setAsking(c.begun)
          if (manages) c.loadDevices()
        }}
      >
        Forget…
      </Button>
      <Fold open={asking !== null} class="crow-fold">
        <Ask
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
              The page forgets {name}, which stops admitting this device{cascade(known, going, ', and')}.
            </>
          ) : (
            <>
              The page forgets {name} and its credential. Revoke it on that computer with{' '}
              <code>tmag auth revoke {id}</code>
            </>
          )}
        </Ask>
      </Fold>
    </li>
  )
}

// Access is who a computer admits: the devices, where it serves its
// credentials, read when they show and again once its watch delivers; else
// the credential this device holds there.
function Access({ c, several }: { c: Computer; several: boolean }) {
  const manages = c.can('credentials')
  const live = c.live.value
  const head = useId()
  useEffect(() => {
    if (manages && live) c.loadDevices()
  }, [c, manages, live])
  return (
    <section class="access" aria-labelledby={head} data-name={c.name}>
      <h3 class="sh-sec" id={head}>
        Devices with access{several && ` to ${title(c)}`}
      </h3>
      {manages ? <Devices c={c} /> : <ThisDevice c={c} />}
    </section>
  )
}

// ThisDevice is the credential this device holds on a computer that does
// not serve its credentials, or has not said yet what it serves, with the id
// tmag auth names it by there; one that said so pairs and revokes devices in
// its terminal only.
function ThisDevice({ c }: { c: Computer }) {
  return (
    <>
      <ul class="cgroup">
        <li class="crow this-device">
          <span class="crow-main">
            <span class="crow-t">
              <span class="label">{c.credential.label}</span>
              <span class="pill">this device</span>
            </span>
            <span class="crow-s mono">{c.credential.id}</span>
          </span>
        </li>
      </ul>
      {c.info.value && (
        <p class="fld-note">
          Its devices are paired and revoked in its terminal, with <span class="mono">tmag auth</span>.
        </p>
      )}
    </>
  )
}

// Devices are the credentials a computer admits, this device's first, the
// way to pair another under them, and last the ids tmag auth names them by,
// where the person asks for them; each other one the person revokes, once
// they confirmed what goes with it: the devices it paired, named once the
// devices read again since they asked showed, and until then any; and this
// one where it descends from it, which the page then forgets the computer
// for. What tmag revoked is what its receipt says: those rows leave as it
// says so, and do not show again while the devices are read again. What a
// computer that does not answer admits shows as it was last read, with
// nothing to do on it; its row above says why.
function Devices({ c }: { c: Computer }) {
  const read = c.devices.value
  // The device the person asks to revoke, and how many reads began before they asked.
  const [asking, setAsking] = useState<{ id: string; after: number } | null>(null)
  const [busy, setBusy] = useState(false)
  // The devices tmag said it revoked.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const part = useRef<HTMLDivElement>(null)
  const mine = c.credential.id
  const all = read.value
  const live = c.live.value
  if (!all) {
    // A computer that does not answer says why above, and is read once it does.
    // Why a read failed takes the place of the note that it reads, in one
    // part of the section, so that neither brings the space between parts.
    if (!live) return null
    return (
      <div>
        <Fold open={!!read.error}>
          {read.error && (
            <p class="callout is-failed" role="status">
              {explain(read.error)}
            </p>
          )}
        </Fold>
        <Fold open={!read.error}>
          <p class="fld-note devices-reading" aria-busy="true">
            <span class="spin" aria-hidden="true" />
            Reading the devices it admits…
          </p>
        </Fold>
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
        leave(c)
        return
      }
      if (part.current?.contains(document.activeElement) || nowhere()) {
        const next = beside(revocable, d.id, new Set([doc.revoked, ...doc.paired]))
        focusOn(
          part.current?.querySelector(next ? `[data-id="${CSS.escape(next.id)}"] .revoke` : '.invite [data-lead]'),
        )
      }
      setGone((was) => new Set([...was, doc.revoked, ...doc.paired]))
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
  const revocable = rows.filter((d) => d.id !== mine && !gone.has(d.id))
  const goes = asking ? paired(all, asking.id) : []
  const known = !!asking && fresh(read, asking.after)
  return (
    <div class="cpart" ref={part}>
      <Fold open={!!read.error}>
        {read.error && (
          <p class="callout is-failed" role="status">
            Not read again: {explain(read.error)}
          </p>
        )}
      </Fold>
      <ul class={cls('cgroup devices', !live && 'stale')} aria-label={`Devices ${title(c)} admits`}>
        {rows.map((d) => (
          <DeviceRow
            key={d.id}
            d={d}
            all={all}
            mine={mine}
            live={live}
            gone={gone.has(d.id)}
            ask={() => {
              setAsking({ id: d.id, after: c.begun })
              c.loadDevices()
            }}
            confirm={
              asking?.id === d.id && (
                <Ask
                  yes="Revoke"
                  can={live}
                  busy={busy}
                  keep={() => setAsking(null)}
                  go={() => void revoke(d, revocable)}
                >
                  {d.label} stops working at once{cascade(known, goes, ', and so do')}.
                  {goes.some((x) => x.id === mine) &&
                    ` This device was paired through it, so it goes too, and the page forgets ${title(c)}.`}
                </Ask>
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
// revoke it, whose confirmation shows in its row while the person asks.
// One that is gone folds away as it was, its confirmation with it.
function DeviceRow({
  d,
  all,
  mine,
  live,
  gone,
  ask,
  confirm,
}: {
  d: Device
  all: readonly Device[]
  mine: string
  live: boolean
  gone: boolean
  ask: () => void
  confirm: ComponentChildren
}) {
  const row = useRef<HTMLDivElement>(null)
  useRefocus(!!confirm, row, '.revoke')
  return (
    <li class="device" data-id={d.id}>
      <Fold open={!gone}>
        <div class="crow" ref={row}>
          <span class="crow-main">
            <span class="crow-t">
              <span class="label">{d.label}</span>
              {d.id === mine && <span class="pill">this device</span>}
            </span>
            <span class="crow-s">{about(d, all, now.value)}</span>
          </span>
          {d.id !== mine && (
            <Button
              size="sm"
              class="revoke"
              aria-label={`Revoke ${d.label}`}
              hidden={!!confirm}
              disabled={!live}
              onClick={ask}
            >
              Revoke…
            </Button>
          )}
          <Fold open={!!confirm} class="crow-fold">
            {confirm}
          </Fold>
        </div>
      </Fold>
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
      <Button kind="plain" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>
          Ids for <span class="mono">tmag auth</span>
        </span>
        <Icon name="chev-d" size="sm" />
      </Button>
      <Fold open={open} class="ids-fold">
        <dl class="ids-list">
          {rows.map((d) => (
            <div class="id-row" key={d.id}>
              <dt>
                {d.label}
                {d.id === mine && <span class="mine"> · this device</span>}
              </dt>
              <dd class="mono">{d.id}</dd>
            </div>
          ))}
        </dl>
      </Fold>
    </div>
  )
}

// Invite pairs another device with a computer: the person names it, and
// the page shows the code the computer made for it, how to use it and how
// long it lasts. While the code shows, the devices are read every two
// seconds, until the device that used it shows. A code that expired says
// so, and the devices are still read, since a phone may have slept through
// its use. The box it does this in unfolds as the way to pair another
// folds away, and folds back into it.
function Invite({ c }: { c: Computer }) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [made, setMade] = useState<Made | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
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
    if (step === 'form' || step === 'made' || nowhere())
      focusOn(step === 'closed' ? opener.current : box.current?.querySelector('[data-lead]'))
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
    <div class="invite adds">
      <Fold open={step === 'closed'}>
        <Button ref={opener} size="sm" icon="plus" data-lead disabled={!c.live.value} onClick={() => setOpen(true)}>
          Pair another device
        </Button>
      </Fold>
      <Fold open={step !== 'closed'} class="adds-box">
        <div class="pairing" ref={box}>
          {used ? (
            <>
              <p class="invite-said" role="status">
                <Icon name="check" />
                {used.label} is paired.
              </p>
              <div class="pair-f">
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
              <div class="pair-f">
                <Button kind="plain" onClick={done}>
                  Cancel
                </Button>
                <Button kind="primary" data-lead onClick={() => setMade(null)}>
                  Make another
                </Button>
              </div>
            </>
          ) : made ? (
            <>
              <p class="fld-l">Code for {made.label}</p>
              <p class="invite-code mono" data-lead tabIndex={-1}>
                {grouped(made.code)}
              </p>
              <Validity made={made} at={at} />
              <p class="fld-note">Works once, until {until}</p>
              <p class="invite-how">
                {c.name
                  ? `Open ${location.origin}/#/add on it, name the computer ${c.name}, and enter the code.`
                  : `Open ${location.origin} on it and enter the code.`}
              </p>
              <div class="pair-f">
                <Button onClick={done}>Hide the code</Button>
              </div>
            </>
          ) : (
            <form class="invite-form" onSubmit={make} aria-busy={busy}>
              <div class="fld">
                <label class="fld-l" for={`${ids}-label`}>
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
                <p class="fld-note" id={`${ids}-hint`}>
                  A new code cancels any unused one, also one made with <span class="mono">tmag auth pair</span>.
                </p>
              </div>
              <Fold open={!!error}>
                <p class="callout is-failed" role="alert">
                  {error}
                </p>
              </Fold>
              <div class="pair-f">
                {busy && <span class="spin" aria-hidden="true" />}
                <Button kind="plain" onClick={done}>
                  Cancel
                </Button>
                <Button kind="primary" type="submit" aria-disabled={busy} disabled={!label.trim() || !c.live.value}>
                  Make a code
                </Button>
              </div>
            </form>
          )}
        </div>
      </Fold>
    </div>
  )
}

// Validity is how much of a code's life is left, as a bar in the accent
// that runs down as it does.
function Validity({ made, at }: { made: Made; at: number }) {
  return (
    <span class="validity" aria-hidden="true">
      <span class="validity-left" style={{ '--left': String(left(made, at)) }} />
    </span>
  )
}

// Alerts say whether tmag on each computer alerts the person away from the
// terminal, where it says, claiming no more than it says: that it runs
// @tmag-notify for what @tmag-alert names, not what that is. Where it says
// they are off, either may be missing, and where it does not say, as an
// older tmag, neither is known: the lines it gives then set both, the alerts
// to those the plugin names unless told otherwise, sent to the person's
// phone through ntfy, to the topic of every computer's alerts. A computer
// that does not say which it is serves nothing, this included.
function Alerts({ all }: { all: readonly Computer[] }) {
  const told = all.filter((c) => c.info.value?.instance)
  if (!told.length) return null
  const topic = ourTopic()
  return (
    <section class="alerts-part" aria-label="Alerts">
      <h3 class="sh-sec">Alerts</h3>
      {told.map((c) => {
        const on = c.info.value?.notify
        const name = title(c)
        return (
          <div class="alerts" key={c.name} data-name={c.name}>
            {on ? (
              <p class="alerts-on">
                <Icon name="bell" class="i-dim alerts-mark" />
                <span>
                  <b class="alerts-t">Alerts on{all.length > 1 && ` · ${name}`}</b>
                  <span class="alerts-what">They go out while you are away from the terminal.</span>
                </span>
              </p>
            ) : (
              <>
                <p class="fld-note">
                  {on === false && <b class="alerts-t">Alerts off. </b>}
                  Get a notification on your phone when an agent needs you: add these lines to{' '}
                  <span class="mono">~/.tmux.conf</span> on {name}.
                </p>
                <Code
                  lang="tmux"
                  what="the lines"
                  code={`${alertLine}\n${notifyLine(location.origin, c.name, topic)}`}
                />
                <p class="fld-note">
                  Subscribe to <span class="mono topic">{topic}</span> in the ntfy app, reload tmux's configuration,
                  then run <span class="mono">tmag notify</span> to test.
                </p>
              </>
            )}
          </div>
        )
      })}
    </section>
  )
}
