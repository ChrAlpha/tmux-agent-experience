import type { Computer } from '../../computer'
import type { Session, Turn } from '../../contract'
import { snippet, unprompted } from '../../places'
import { type Entry, labelOf, whereIs } from '../../store'
import { run } from '../../view'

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

// nameOf names a session as the list's row does: by the window's label the
// person or a start gave it, else by what it says it works on while it
// works, from its screen where the page reads it, else by what its last
// turn was asked, else by where it runs.
export function nameOf(e: Entry, last: Turn | null | undefined, screen = false): string {
  const { c, s } = e
  const works = s.state === 'working' ? worksOn(c, s, screen) : undefined
  return labelOf(e) || works || asked(last) || whereIs(e)?.name || s.id.slice(0, 8)
}

/** Who sent a prompt, as the line tmag writes over an agent's says: its agent, its session, and whether it replies. */
export interface Sender {
  agent: string
  session: string
  reply: boolean
}

// sender reads the line tmag writes over a prompt an agent sent: "[tmag]
// From AGENT SESSION, another agent." or "[tmag] Reply from …".
export function sender(text: string): Sender | undefined {
  const m = /^\[tmag\] (From|Reply from) (\S+)(?: (\S+))?, another agent/.exec(text)
  if (!m) return undefined
  return { agent: m[2] ?? '', session: m[3] ?? '', reply: m[1] === 'Reply from' }
}
