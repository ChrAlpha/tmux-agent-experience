import type { Computer } from '../../computer'
import type { Session } from '../../contract'

// Unit C fills this module: what a session's directory changed, with the
// comments the person writes on its lines, and what a place agents left
// changed.

/** A session's Changes lens. */
export function ChangesLens(_: { c: Computer; s: Session }) {
  return null
}

/** What the work tree of a place agents left on computer c changed. */
export function DirChanges(_: { c: Computer; dir: string }) {
  return null
}
