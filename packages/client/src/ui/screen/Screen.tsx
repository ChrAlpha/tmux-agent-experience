import type { ComponentChildren } from 'preact'
import type { Computer } from '../../computer'
import type { Session } from '../../contract'

// Unit K fills this module: a pane's screen on ink, its keys and the line
// over them, giving it the keyboard, and the pane of an agent that shows
// no session yet.

/** A session's Screen lens; strip is what the session asks, for the phone's bar over the keys. */
export function ScreenLens(_: { c: Computer; s: Session; strip?: ComponentChildren }) {
  return null
}

/** The pane of an agent on computer c that shows no session yet. */
export function PaneView(_: { c: Computer; pane: string }) {
  return null
}
