import { useEffect, useState } from 'preact/hooks'
import { Failure } from '../api'
import type { Computer } from '../computer'
import { type Device, minimum } from '../contract'
import { grouped, ordered, paired } from '../devices'
import { hash } from '../route'
import { computers, forget, now, title } from '../store'
import { ago } from '../view'
import { cls, explain, lost } from './explain'
import { useFrame } from './frame'
import { Header } from './Header'

// Settings are the computers this device works with: how each answers, the
// devices each admits, this one among them, which the person pairs and
// revokes there where it serves its credentials, and the way to forget it;
// and the way to add another.
export function Settings() {
  const frame = useFrame()
  return (
    <div class="screen settings" ref={frame}>
      <Header title="Computers" />
      <main class="scroll">
        <ul class="computers">
          {computers.value.map((c) => (
            <Machine key={c.name} c={c} />
          ))}
        </ul>
        <a class="button" href={hash({ name: 'add' })}>
          Add a computer
        </a>
        <p class="muted about">tmag-client {import.meta.env.VERSION}</p>
      </main>
    </div>
  )
}

// state says how a computer answers.
function state(c: Computer): { text: string; tone: '' | 'wait' | 'bad' } {
  const p = c.problem.value
  if (c.live.value && c.outdated.value)
    return {
      text: `tmag ${c.outdated.value} is older than this page needs: update it to ${minimum} or later.`,
      tone: 'bad',
    }
  if (c.live.value) return { text: `Connected · tmag ${c.info.value?.version ?? ''}`.trim(), tone: '' }
  if (p) return { text: `${explain(p)} Trying again…`, tone: 'bad' }
  return { text: 'Connecting…', tone: 'wait' }
}

// Machine is one computer: the devices it admits where it serves its
// credentials, read when it shows and again once its watch delivers, else
// the credential this device holds there.
function Machine({ c }: { c: Computer }) {
  const s = state(c)
  const manages = c.can('credentials')
  const live = c.live.value
  useEffect(() => {
    if (manages && live) c.loadDevices()
  }, [c, manages, live])
  return (
    <li class="computer">
      <div class="line1">
        <span class={cls('light', s.tone)} aria-hidden="true" />
        <span class="name">{title(c)}</span>
        <span class="meta mono">{c.name ? `/${c.name}/` : location.host}</span>
      </div>
      <p class={cls('state', s.tone === 'bad' && 'error')}>{s.text}</p>
      {manages ? (
        <Devices c={c} />
      ) : (
        <p class="muted">
          This device: {c.credential.label} · <span class="mono">{c.credential.id}</span>
        </p>
      )}
      <Forget c={c} manages={manages} />
    </li>
  )
}

// about says when a device was paired, by which, and until when it is admitted.
function about(d: Device, all: readonly Device[], at: number): string {
  const when = ago(d.created, at)
  const by = d.paired_by && (all.find((x) => x.id === d.paired_by)?.label ?? d.paired_by)
  return [
    `paired ${when === 'now' ? 'just now' : `${when} ago`}${by ? ` by ${by}` : ''}`,
    d.expires && `until ${new Date(d.expires).toLocaleDateString()}`,
    d.id,
  ]
    .filter(Boolean)
    .join(' · ')
}

// Devices are the credentials a computer admits, this device's first; each
// other one the person revokes, once they confirmed what goes with it: the
// devices it paired, named once the devices read again since they asked
// showed, and until then any; and this one where it descends from it, which
// the page then forgets the computer for. What tmag revoked is what its
// receipt says.
function Devices({ c }: { c: Computer }) {
  const read = c.devices.value
  // The device the person asks to revoke, and how many reads began before they asked.
  const [asking, setAsking] = useState<{ id: string; after: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ text: string; error?: boolean } | null>(null)
  const mine = c.credential.id
  const all = read.value
  if (!all) {
    // A computer that does not answer says why above, and is read once it does.
    if (!c.live.value) return null
    return (
      <p class={cls('muted', read.error && 'error')}>
        {read.error ? explain(read.error) : 'Reading the devices it admits…'}
      </p>
    )
  }

  async function revoke(d: Device) {
    setBusy(true)
    setSaid(null)
    try {
      const doc = await c.revoke(d.id)
      if (doc.revoked === mine || doc.paired.includes(mine)) {
        forget(c)
        return
      }
      const n = doc.paired.length
      setSaid({ text: `Revoked ${d.label}${n ? `, and ${n} device${n === 1 ? '' : 's'} it paired` : ''}.` })
      setAsking(null)
    } catch (e) {
      if (!computers.value.includes(c)) return
      // What a lost answer did, the devices read again show.
      c.loadDevices()
      setSaid({
        text:
          e instanceof Failure && lost(e)
            ? `The computer did not say whether it revoked ${d.label}: the list shows what it admits now.`
            : `Not revoked: ${explain(e)}`,
        error: true,
      })
    } finally {
      setBusy(false)
    }
  }

  const goes = asking && paired(all, asking.id)
  const known = !!asking && fresh(read, asking.after)
  return (
    <>
      {read.error && (
        <p class="stale" role="status">
          Not read again: {explain(read.error)}
        </p>
      )}
      <p class="legend">Devices</p>
      <ul class="devices" aria-label={`Devices ${title(c)} admits`}>
        {ordered(all, mine).map((d) => (
          <li key={d.id} class="device">
            <div class="line1">
              <span class="label">{d.label}</span>
              {d.id === mine && <span class="tag">this device</span>}
              {d.id !== mine && asking?.id !== d.id && (
                <button
                  class="link danger"
                  type="button"
                  aria-label={`Revoke ${d.label}`}
                  onClick={() => {
                    setAsking({ id: d.id, after: c.begun })
                    setSaid(null)
                    c.loadDevices()
                  }}
                >
                  Revoke
                </button>
              )}
            </div>
            <p class="muted mono">{about(d, all, now.value)}</p>
            {asking?.id === d.id && goes && (
              <div class="confirm">
                <p>
                  {d.label} stops working at once
                  {cascade(known, goes, ', and so do')}.
                  {goes.some((x) => x.id === mine) &&
                    ` This device was paired through it, so it goes too, and the page forgets ${title(c)}.`}
                </p>
                <div class="actions">
                  <button type="button" onClick={() => setAsking(null)}>
                    Keep
                  </button>
                  <button class="danger" type="button" disabled={busy} onClick={() => void revoke(d)}>
                    Revoke
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {said && (
        <p class={cls('said', said.error && 'error')} role="status">
          {said.text}
        </p>
      )}
      <Invite c={c} />
    </>
  )
}

// fresh says whether the devices shown were read since a count of reads
// begun was taken.
const fresh = (read: { began?: number }, after: number) => (read.began ?? 0) > after

// cascade says which devices go with one revoked, joined to what goes as
// so: the devices it paired, by name once the devices were read since the
// person asked, and any until then.
function cascade(known: boolean, goes: readonly Device[], so: string): string {
  if (!known) return `${so} any devices it paired`
  return goes.length ? `${so} the devices it paired: ${goes.map((d) => d.label).join(', ')}` : ''
}

/** How long an invitation lasts, as docs/http-api.md says: ten minutes. */
const invitation = 10 * 60_000

// Invite pairs another device with a computer: the person names it, and
// the page shows the code the computer made for it, how to use it and
// until when. While the code shows, the devices are read every two seconds:
// a device this one paired by that name while the code was good, by the
// computer's clock, used it or one that replaced it, so the code is spent
// either way. A code that expired says so, and the devices are still read,
// since a phone may have slept through its use.
function Invite({ c }: { c: Computer }) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [made, setMade] = useState<{ code: string; expires: string; label: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mine = c.credential.id
  const all = c.devices.value.value ?? []
  // By the computer's clock, the code was made an invitation's life before it expires.
  const until = made ? Date.parse(made.expires) : 0
  const joined =
    made &&
    all.find((d) => {
      const at = Date.parse(d.created)
      return d.paired_by === mine && d.label === made.label && at >= until - invitation && at <= until
    })
  const expired = !!made && !joined && Date.parse(made.expires) <= now.value
  const waiting = !!made && !joined
  useEffect(() => {
    if (!waiting) return
    const again = setInterval(() => document.hidden || c.loadDevices(), 2000)
    return () => clearInterval(again)
  }, [c, waiting])

  async function make(e: Event) {
    e.preventDefault()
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

  if (made) {
    return (
      <div class="invite">
        {joined ? (
          <>
            <p role="status">{joined.label} is paired.</p>
            <button type="button" onClick={done}>
              Done
            </button>
          </>
        ) : expired ? (
          <>
            <p role="status">The code for {made.label} expired.</p>
            <button type="button" onClick={() => setMade(null)}>
              Make another
            </button>
          </>
        ) : (
          <>
            <p class="muted">The code for {made.label}:</p>
            <p class="code">{grouped(made.code)}</p>
            <p class="muted">
              Open {location.origin} on it
              {c.name ? `, choose Another computer, name it ${c.name},` : ''} and enter the code. It works once, until{' '}
              {new Date(made.expires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
            </p>
            <button class="link" type="button" onClick={done}>
              Hide the code
            </button>
          </>
        )}
      </div>
    )
  }
  if (!open) {
    return (
      <button class="link" type="button" onClick={() => setOpen(true)}>
        Pair another device
      </button>
    )
  }
  return (
    <form class="invite" onSubmit={make}>
      <input
        aria-label="Device"
        placeholder="Which device: tablet, laptop…"
        maxLength={128}
        required
        value={label}
        onInput={(e) => setLabel(e.currentTarget.value)}
      />
      <div class="actions">
        <button type="button" onClick={done}>
          Cancel
        </button>
        <button class="primary" type="submit" disabled={busy || !label.trim()}>
          Make a code
        </button>
      </div>
      <p class="muted">A new code replaces one not used yet, one made in the terminal too.</p>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

// Forget drops a computer from the page. One that serves its credentials
// revokes this device's first, with the devices it paired, which the
// confirmation names as the devices read again when it opens show; one that
// does not, or that could not, leaves that to the person, in the terminal
// there.
function Forget({ c, manages }: { c: Computer; manages: boolean }) {
  // How many reads began before the person asked to forget, while they ask.
  const [asking, setAsking] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const id = c.credential.id
  if (asking === null) {
    return (
      <button
        class="link danger"
        type="button"
        onClick={() => {
          setAsking(c.begun)
          if (manages) c.loadDevices()
        }}
      >
        Forget this computer
      </button>
    )
  }
  async function confirm() {
    if (!manages || failed) {
      forget(c)
      return
    }
    setBusy(true)
    try {
      await c.revoke(id)
      forget(c)
    } catch (e) {
      // A computer that no longer admits this device is forgotten already.
      if (!computers.value.includes(c)) return
      const unknown = e instanceof Failure && lost(e)
      // One that revoked it says so to the devices read again: it forgets this device.
      if (unknown) c.loadDevices()
      setFailed(
        unknown
          ? 'The computer did not say whether it revoked this device.'
          : `It did not revoke this device: ${explain(e)}`,
      )
      setBusy(false)
    }
  }
  const read = c.devices.value
  const going = paired(read.value ?? [], id)
  const known = !!read.value && fresh(read, asking)
  return (
    <div class="confirm">
      {failed ? (
        <p>
          {failed} Forget it anyway? Then, if <code>tmag auth list</code> there still lists it, revoke it with{' '}
          <code>tmag auth revoke {id}</code>
        </p>
      ) : manages ? (
        <p>
          The page forgets {title(c)}, which stops admitting this device
          {cascade(known, going, ', and')}.
        </p>
      ) : (
        <p>
          The page forgets {title(c)} and its credential. Revoke it on that computer with{' '}
          <code>tmag auth revoke {id}</code>
        </p>
      )}
      <div class="actions">
        <button
          type="button"
          onClick={() => {
            setAsking(null)
            setFailed('')
          }}
        >
          Keep
        </button>
        <button class="danger" type="button" disabled={busy} onClick={() => void confirm()}>
          {failed ? 'Forget anyway' : 'Forget'}
        </button>
      </div>
    </div>
  )
}
