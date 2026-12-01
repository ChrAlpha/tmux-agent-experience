// The devices a computer admits, as its credentials list them: who paired
// whom, when, what revoking one takes with it, and the code that pairs
// another.

import type { Device } from './contract'

// paired is every device a device paired, and those they paired, as
// revoking it revokes them: never the device itself.
export function paired(devices: readonly Device[], id: string): Device[] {
  const gone = new Set([id])
  const out: Device[] = []
  for (let more = true; more; ) {
    more = false
    for (const d of devices) {
      if (d.paired_by && gone.has(d.paired_by) && !gone.has(d.id)) {
        gone.add(d.id)
        out.push(d)
        more = true
      }
    }
  }
  return out
}

// ordered is the devices with one first, then in the order they were paired.
export const ordered = (devices: readonly Device[], first: string) =>
  [...devices].sort(
    (a, b) => Number(b.id === first) - Number(a.id === first) || Date.parse(a.created) - Date.parse(b.created),
  )

// beside is the device to go on to once one went with those it took: the
// next of those that stay, or else the one before it.
export function beside(devices: readonly Device[], id: string, gone: ReadonlySet<string>): Device | undefined {
  const at = devices.findIndex((d) => d.id === id)
  const stays = (d: Device) => !gone.has(d.id)
  return devices.slice(at + 1).find(stays) ?? devices.slice(0, Math.max(at, 0)).findLast(stays)
}

// cascade says which devices go with one revoked, joined to what goes as
// so: the devices it paired, by name once the devices were read since the
// person asked, and any until then.
export function cascade(known: boolean, goes: readonly Device[], so: string): string {
  if (!known) return `${so} any devices it paired`
  return goes.length ? `${so} the devices it paired: ${goes.map((d) => d.label).join(', ')}` : ''
}

// revoked says what a revocation took: the device, and how many it paired.
export const revoked = (label: string, n: number) =>
  `Revoked ${label}${n ? `, and ${n} device${n === 1 ? '' : 's'} it paired` : ''}.`

// inWords says how long ago a time was, as a person says it: just now, 12
// min ago, 3 h ago, 2 days ago, or after a week the day.
export function inWords(iso: string, at: number): string {
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return ''
  const s = Math.max(0, (at - then) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const days = Math.floor(s / 86400)
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`
  return `on ${day(then, at)}`
}

// day names the day of a time, with its year when it is not this one's, in
// one piece a line does not break.
function day(then: number, at: number): string {
  const year = new Date(then).getFullYear() !== new Date(at).getFullYear()
  return new Date(then)
    .toLocaleDateString([], { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) })
    .replaceAll(' ', '\u00a0')
}

// about says when a device was paired, by which device, and until when it
// is admitted: the device that paired it by its label while the list holds
// it. A line that wraps carries each dot over with what it introduces, and
// the day a device is admitted until whole.
export function about(d: Device, all: readonly Device[], at: number): string {
  const when = inWords(d.created, at)
  const by = d.paired_by && (all.find((x) => x.id === d.paired_by)?.label ?? d.paired_by)
  return [
    `Paired${when ? ` ${when}` : ''}${by ? ` by ${by}` : ''}`,
    d.expires && `until\u00a0${day(Date.parse(d.expires), at)}`,
  ]
    .filter(Boolean)
    .join(' ·\u00a0')
}

// grouped writes a pairing code in groups of four, which pairing reads back
// whatever its spaces.
export const grouped = (code: string) => code.replace(/(.{4})(?=.)/g, '$1 ')

/** How long a code to pair a device lasts, as docs/http-api.md says: ten minutes. */
export const invitation = 10 * 60_000

/** A code this device made to pair another, for the label the person gave it, until it expires. */
export interface Made {
  code: string
  label: string
  expires: string
}

// joined is the device a code was used for: one this device paired by its
// label while the code was good, by the computer's clock. It used the code,
// or one that replaced it, so the code is spent either way.
export function joined(made: Made, devices: readonly Device[], mine: string): Device | undefined {
  const until = Date.parse(made.expires)
  return devices.find((d) => {
    const at = Date.parse(d.created)
    return d.paired_by === mine && d.label === made.label && at >= until - invitation && at <= until
  })
}

// left is how much of a code's life is left, from 1 as it is made to 0 as
// it expires.
export const left = (made: Made, at: number) => Math.min(1, Math.max(0, (Date.parse(made.expires) - at) / invitation))
