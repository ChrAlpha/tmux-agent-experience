import { useEffect } from 'preact/hooks'
import type { Computer } from '../computer'
import type { Session, Turn } from '../contract'
import { snippet, unprompted } from '../places'
import { type Entry, labelOf, whereIs } from '../store'
import { agentName, run, unwritten } from '../view'

// How a session is named wherever it shows, a list's row, its own head and
// what another session's says of it alike: by the window's label the person
// or a start gave it, else by what it says it works on while it works, else
// by what its last turn was asked, else by where it runs.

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

// current is the last turn read when it is the turn tmag reports the session
// in, or tmag names none.
const current = (s: Session, last: Turn | null): Turn | null => (last && (!s.turn || last.id === s.turn) ? last : null)

// useLast reads a session's last turn, which names it, for its row and for
// what another session's says of it, as its state or turn changes, or,
// while it works, what its sessions run says tmag heard from it later, as
// it does while it writes on its way to its reply; and again every second,
// three times, while the transcript does not show yet the turn tmag
// reports, or the reply to it once it ended, as Claude Code may write after
// its Stop hook.
export function useLast({ c, s }: Entry): Turn | null | undefined {
  const heard = s.state === 'working' ? run(c.pulse.value.value, s)?.last_hook_at : undefined
  const at = `${s.state}/${s.kind}/${s.turn}/${heard ?? ''}`
  const last = c.latest(s.id)
  const late = !!s.turn && last !== undefined && (!current(s, last) || (!!last && unwritten(s, [last])))
  useEffect(() => {
    if (c.can('read')) c.loadLast(s.id, at)
  }, [c, s.id, at])
  useEffect(() => {
    if (!late || !c.can('read')) return
    let n = 0
    const again = setInterval(() => {
      if (++n > 3) clearInterval(again)
      else c.loadLast(s.id, `${at}/${n}`)
    }, 1000)
    return () => clearInterval(again)
  }, [c, s.id, at, late])
  return last
}

// placed names another session by where it runs, from a session here: in
// the same project, by its branch where that differs, or its agent where
// that does, or else its id; else by its project, or its id.
function placed(c: Computer, s: Session, here: Session | undefined): string {
  const w = whereIs({ c, s })
  const h = here && whereIs({ c, s: here })
  if (w && h && w.root === h.root) {
    if (w.branch && w.branch !== h.branch) return w.branch
    return s.agent !== here?.agent ? agentName(s.agent) : s.id.slice(0, 8)
  }
  return w?.name ?? s.id.slice(0, 8)
}

/** Another session of computer c, named from a session here as its own row names it, else by where it runs. */
export function Called({ c, s, here }: { c: Computer; s: Session; here?: Session }) {
  return <>{toldOf({ c, s }, useLast({ c, s })) || placed(c, s, here)}</>
}
