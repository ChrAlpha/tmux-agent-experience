import type { Computer } from '../../computer'

// Unit N fills this module: the Now list beside a stage (its head and
// sections), the phone's Now page, the stage before the person opens
// anything, and a place agents left.

/** The head of the list beside the stage: its title, how it groups, starting an agent. */
export function NowHead() {
  return <div class="d-list-head" />
}

/** What the list beside the stage lists, as it groups it. */
export function NowBody() {
  return <div class="d-list-body" />
}

/** The phone's first page: what waits, what works, what rests, the places agents left. */
export function NowPage() {
  return null
}

/** The stage beside the list before the person opens anything. */
export function StageEmpty() {
  return null
}

/** A place agents left on computer c: what its directory changed, and starting there again. */
export function PlaceView(_: { c: Computer; dir: string }) {
  return null
}
