import type { Computer } from '../../computer'

// Unit M fills this module: the computers this device works with, pairing,
// their devices and alerts, and what holds for the whole page about them.

/** The page before it works with any computer: pairing the first. */
export function Pair() {
  return null
}

/** The sheet of the computers this device works with. */
export function ComputersSheet() {
  return null
}

/** The sheet that pairs another computer. */
export function PairSheet() {
  return null
}

/** What holds for the whole page: a computer that does not answer or is too old, one the page forgot, a start left. */
export function Notices() {
  return null
}

/** A link to a computer the page does not work with: as a stage or page of its own, or bare, in a frame of another's. */
export function Missing(_: { name: string; bare?: boolean }) {
  return null
}

/** A link to a computer that does not say which computer it is. */
export function Nameless(_: { c: Computer }) {
  return null
}
