import type { Computer } from '../../computer'
import type { View } from '../../route'

// Unit S fills this module: a session, beside the list as a stage and on a
// phone as a page: its head and lenses, its turns, what it asks, the
// decision bar, the composer, and reviewing what waits.

/** A session of computer c, with the request a link names and the lens its address names. */
export function SessionView(_: { c: Computer; id: string; request?: string; view?: View }) {
  return null
}
