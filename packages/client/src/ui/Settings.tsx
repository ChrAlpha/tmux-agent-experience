import { useEffect, useState } from 'preact/hooks'
import { Failure } from '../api'
import type { Computer } from '../computer'
import { type Device, minimum } from '../contract'
import { grouped, ordered, paired, takes } from '../devices'
import { hash } from '../route'
import { computers, forget, now, title } from '../store'
import { ago } from '../view'
import { cls, explain } from './explain'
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
// devices it paired, and this one where it descends from it, which the page
// then forgets the computer for.
function Devices({ c }: { c: Computer }) {
  const read = c.devices.value
  const [asking, setAsking] = useState<string | null>(null)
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
          e instanceof Failure && e.status === 0
            ? `The computer did not say whether it revoked ${d.label}: the list shows what it admits.`
            : `Not revoked: ${explain(e)}`,
        error: true,
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {read.error && (
        <p class="stale" role="status">
          Not read again: {explain(read.error)}
        </p>
      )}
      <p class="legend">Devices</p>
      <ul class="devices" aria-label={`Devices ${title(c)} admits`}>
        {ordered(all, mine).map((d) => {
          const goes = paired(all, d.id)
          return (
            <li key={d.id} class="device">
              <div class="line1">
                <span class="label">{d.label}</span>
                {d.id === mine && <span class="tag">this device</span>}
                {d.id !== mine && asking !== d.id && (
                  <button
                    class="link danger"
                    type="button"
                    aria-label={`Revoke ${d.label}`}
                    onClick={() => {
                      setAsking(d.id)
                      setSaid(null)
                    }}
                  >
                    Revoke
                  </button>
                )}
              </div>
              <p class="muted mono">{about(d, all, now.value)}</p>
              {asking === d.id && (
                <div class="confirm">
                  <p>
                    {d.label} stops working at once
                    {goes.length ? `, and so do the devices it paired: ${goes.map((x) => x.label).join(', ')}` : ''}.
                    {takes(all, d.id, mine) &&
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
          )
        })}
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

// Invite pairs another device with a computer: the person names it, and
// the page shows the code the computer made for it, how to use it and
// until when. While the code shows, the devices are read every two seconds,
// until one this device paired after it shows: the other device used it.
function Invite({ c }: { c: Computer }) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [made, setMade] = useState<{ code: string; expires: string; label: string; before: Set<string> } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mine = c.credential.id
  const all = c.devices.value.value ?? []
  const joined = made && all.find((d) => !made.before.has(d.id) && d.paired_by === mine)
  const expired = !!made && !joined && Date.parse(made.expires) <= now.value
  const waiting = !!made && !joined && !expired
  useEffect(() => {
    if (!waiting) return
    const again = setInterval(() => document.hidden || c.loadDevices(), 2000)
    return () => clearInterval(again)
  }, [c, waiting])

  async function make(e: Event) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const before = new Set(all.map((d) => d.id))
    try {
      const p = await c.invite(label.trim())
      setMade({ ...p, label: label.trim(), before })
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
            <p role="status">The code for {made.label} expired unused.</p>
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
// revokes this device's first, so that nothing is left to revoke on it; one
// that does not, or that could not, leaves that to the person, in the
// terminal there.
function Forget({ c, manages }: { c: Computer; manages: boolean }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const id = c.credential.id
  if (!asking) {
    return (
      <button class="link danger" type="button" onClick={() => setAsking(true)}>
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
      setFailed(`It did not revoke this device: ${explain(e)}`)
      setBusy(false)
    }
  }
  return (
    <div class="confirm">
      {failed ? (
        <p>
          {failed} Forget it anyway? Then revoke its credential there with <code>tmag auth revoke {id}</code>
        </p>
      ) : manages ? (
        <p>The page forgets {title(c)}, which stops admitting this device.</p>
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
            setAsking(false)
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
