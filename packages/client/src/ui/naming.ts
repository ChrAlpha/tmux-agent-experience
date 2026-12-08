import type { Computer } from '../computer'
import type { Session, Turn } from '../contract'
import { snippet, unprompted } from '../places'
import { type Entry, labelOf, whereIs } from '../store'
import { run } from '../view'

// How a session is named wherever it shows, a list's row and its own head
// alike: by the window's label the person or a start gave it, else by what
// it says it works on while it works, else by what its last turn was
// asked, else by where it runs.

// worksOn is what a session says it works on: the title its agent gave its
// pane, as the page last read its screen where it reads one, else as the
// list of what sessions run last said.
export const worksOn = (c: Computer, s: Session, screen: boolean): string | undefined =>
  (screen ? c.screenOf(s.id).value.value?.title : undefined) || run(c.pulse.value.value, s)?.title

// asked is the first line of what a turn was asked, without the line tmag
// writes over an agent's prompt, as plain text.
export function asked(t: Turn | null | undefined): string {
  const text = unprompted(t?.prompts[0]?.text ?? '')
  const line = text.split('\n').find((l) => l.trim()) ?? ''
  return snippet(line, 160)
}

// toldOf is what names a session by what was said of it, if anything: its
// label, what it works on, what it was last asked.
export function toldOf(e: Entry, last: Turn | null | undefined, screen = false): string {
  const works = e.s.state === 'working' ? worksOn(e.c, e.s, screen) : undefined
  return labelOf(e) || works || asked(last)
}

// nameOf names a session, by where it runs where nothing was said of it.
export const nameOf = (e: Entry, last: Turn | null | undefined, screen = false): string =>
  toldOf(e, last, screen) || whereIs(e)?.name || e.s.id.slice(0, 8)
