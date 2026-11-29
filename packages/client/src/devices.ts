// The devices a computer admits, as its credentials list them: who paired
// whom, and what revoking one takes with it.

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

// takes says whether revoking a device takes another with it: the device
// itself, or one it paired, however far down.
export const takes = (devices: readonly Device[], id: string, other: string) =>
  id === other || paired(devices, id).some((d) => d.id === other)

// ordered is the devices with one first, then in the order they were paired.
export const ordered = (devices: readonly Device[], first: string) =>
  [...devices].sort(
    (a, b) => Number(b.id === first) - Number(a.id === first) || Date.parse(a.created) - Date.parse(b.created),
  )

// grouped writes a pairing code in groups of four, which pairing reads back
// whatever its spaces.
export const grouped = (code: string) => code.replace(/(.{4})(?=.)/g, '$1 ')
