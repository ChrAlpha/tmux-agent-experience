import type { ComponentChildren, RefObject } from 'preact'
import { Fragment } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Computer } from '../../computer'
import type { Session, Turn } from '../../contract'
import { explain } from '../../explain'
import { hash } from '../../route'
import { among, filled, type Held, held, lasted, merged, took, updateCount } from '../../turns'
import { helpers, hostNow, span, step, waitsFor } from '../../view'
import { useSecond } from '../kit/clock'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { Icon } from '../kit/Icon'
import { say } from '../kit/say'
import { Called } from '../naming'
import type { Hold, Reader } from './follow'
import { Markdown } from './Markdown'

// The way of a turn is what its agent wrote before its reply. While the turn
// runs it is the turn's text, as a reply is once the turn ended: a document
// the agent is still writing, with a cursor at its end. Once the turn ended
// it folds to a line over the reply that takes its place.

/** What else stands in a turn that runs, where it came among what the agent wrote: a prompt it was given, a decision; at no time, what is still on its way to the agent. */
export interface Aside {
  key: string
  at?: string
  node: ComponentChildren
}

// Of a turn that wrote more than `most` by the time it first shows, only the
// last `recent` show, under the way to those before them. What shows stays:
// the document grows at its end alone.
const most = 10
const recent = 8

// useWay is what a turn's agent wrote, as far as the page read it: what a
// read of the turns gives, each text cut at 2 KiB and the last 20 of them,
// and what it gave before; whole once the person asks for what it lacks.
function useWay(c: Computer, id: string, turn: Turn) {
  const given = useRef<Held | undefined>(undefined)
  const [whole, setWhole] = useState<Turn>()
  const [reading, setReading] = useState(false)
  const [failed, setFailed] = useState(false)
  const now = held(turn)
  given.current = merged(given.current, now)
  const read = async () => {
    if (reading || !turn.id) return
    setReading(true)
    try {
      setWhole(await c.wholeTurn(id, turn.id))
      setFailed(false)
    } catch (e) {
      setFailed(true)
      say(explain(e), true)
    } finally {
      setReading(false)
    }
  }
  // Its agent may add to the last text that was read whole, which a read of
  // the turns that cuts it does not show: it is read again once the turn was
  // written further, and where that fails, the person may ask for the rest.
  const last = whole ? updateCount(whole) - 1 : -1
  const grows = !!now.updates[last - now.from]?.cut
  // biome-ignore lint/correctness/useExhaustiveDependencies: it reads again only as the turn is written further
  useEffect(() => {
    if (grows && Date.parse(turn.until ?? '') > Date.parse(whole?.until ?? '')) void read()
  }, [whole, turn.until])
  const all = filled(given.current, whole && held(whole))
  const from = all.from
  const updates = all.updates.map((u, i) => (failed && grows && from + i === last ? { ...u, cut: true } : u))
  return { from, updates, reading, read, partial: from > 0 || updates.some((u) => u.cut) }
}

// useKeep keeps an element where it shows as the person presses what changes
// the turn over it: it gives what puts it back with that change.
function useKeep(hold: Hold) {
  const [kept, setKept] = useState<{ put: () => void }>()
  useLayoutEffect(() => kept?.put(), [kept])
  return (at: Element | null | undefined) => {
    const put = hold(at)
    return () => setKept({ put })
  }
}

// Written is what an agent wrote on its way, in the order it wrote it, in
// the type of its reply, with what stands among it.
function Written({
  way,
  first,
  unfold,
  asides,
  hold,
  live,
}: {
  way: ReturnType<typeof useWay>
  /** The first of what it wrote that shows. */
  first: number
  /** Shows those before it. */
  unfold: () => void
  asides: readonly Aside[]
  hold: Hold
  live: boolean
}) {
  const { from, updates, reading } = way
  const before = Math.max(first, from)
  const box = useRef<HTMLDivElement>(null)
  const keep = useKeep(hold)
  // What a whole read brings in over the text the person reads leaves it
  // where they read it.
  const show = async (text: Element | null | undefined, earlier = false) => {
    const put = keep(text)
    if (!earlier || from) await way.read()
    if (earlier) unfold()
    put()
  }
  const texts = updates.slice(before - from).map((u, i, shown) => ({
    key: `text-${before + i}`,
    at: u.at,
    node: (
      <>
        <Markdown class={cls('way-text', live && i === shown.length - 1 && 'is-last')} src={u.text} />
        {u.cut && (
          <button
            type="button"
            class="way-more"
            disabled={reading}
            onClick={(e) => void show(e.currentTarget.previousElementSibling)}
          >
            {reading ? 'Reading…' : 'Show all'}
            {!reading && <Icon name="chev-d" size="sm" />}
          </button>
        )}
      </>
    ),
  }))
  if (!before && !texts.length && !asides.length) return null
  return (
    <div class="way" ref={box}>
      {before > 0 && (
        <button
          type="button"
          class="way-more"
          disabled={reading}
          onClick={() => void show(box.current?.querySelector('.way-text'), true)}
        >
          {!reading && <Icon name="up" size="sm" />}
          {reading ? 'Reading…' : `${before} earlier`}
        </button>
      )}
      {among(texts, asides).map((part) => (
        <Fragment key={part.key}>{part.node}</Fragment>
      ))}
    </div>
  )
}

/** Whether what a turn's agent wrote on its way shows. */
interface Shows {
  open: boolean
  /** Whether it shows by itself, and not as the person pressed. */
  itself: boolean
  ask: (open: boolean) => void
}

/**
 * useShows says whether what a turn's agent wrote on its way shows, in the
 * section of the turns that is the turn: while it runs; once it ended, as the
 * person asks, and by itself while there is no reply, as of a turn that was
 * stopped, whose only words these are, and where the reply came under a
 * person who reads the turn on their own. What shows by itself stays as it
 * was while the turn ran, and where it was for who reads it.
 */
export function useShows(
  turn: Turn | undefined,
  live: boolean,
  section: RefObject<HTMLElement | null>,
  reader: Reader,
): Shows {
  const [asked, ask] = useState<boolean>()
  const stage = live ? 'runs' : turn?.reply ? 'answered' : 'unanswered'
  const was = useRef({ stage, open: false, read: false, put: () => {} }).current
  if (was.stage !== stage) {
    // Measured as it still shows, before the turn is drawn as it is now: what
    // the agent wrote before what began the turn, as more comes between them.
    const parts = (of: string) => (was.open && section.current?.querySelectorAll(of)) || []
    const part = reader.reads([...parts('.way > *'), ...parts('.band > *')])
    was.stage = stage
    was.read = !!part
    was.put = reader.hold(part)
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it put back stays as the person scrolls on
  useLayoutEffect(() => was.put(), [stage])
  const itself = live || was.read || !turn?.reply
  was.open = asked ?? itself
  return { open: was.open, itself, ask }
}

/**
 * Way is what a turn's agent wrote on its way, with what the turn was given
 * and the person decided meanwhile where it came: the turn's text while it
 * runs, and once it ended, under how long its agent worked on it, which opens
 * and folds it. An answer that came at once says nothing of its way.
 */
export function Way({
  c,
  id,
  turn,
  live,
  shows,
  asides,
  hold,
}: {
  c: Computer
  id: string
  turn: Turn
  /** Whether the turn runs. */
  live: boolean
  shows: Shows
  asides: readonly Aside[]
  hold: Hold
}) {
  const way = useWay(c, id, turn)
  const wrote = way.from + way.updates.length
  const [first, setFirst] = useState(live && wrote > most ? wrote - recent : 0)
  const keep = useKeep(hold)
  const ms = took(turn)
  const words = <>Worked{ms !== undefined && <span class="num"> {lasted(ms)}</span>}</>
  if (!live && !wrote && !asides.length) return ms !== undefined && ms >= 60_000 ? <p class="worked">{words}</p> : null
  const toggle = async (button: Element) => {
    const put = keep(button)
    if (!shows.open && way.partial) await way.read()
    if (!shows.open) setFirst(0)
    shows.ask(!shows.open)
    put()
  }
  return (
    <>
      {!live && (
        <button
          key="worked"
          type="button"
          class="worked"
          aria-expanded={shows.open}
          aria-busy={way.reading || undefined}
          onClick={(e) => void toggle(e.currentTarget)}
        >
          {words}
          <Icon name="chev-r" size="sm" />
        </button>
      )}
      {/* It folds as the person presses; what closes as the reply comes is simply gone. */}
      <Fold key={`itself-${shows.itself}`} open={shows.open}>
        <Written way={way} first={first} unfold={() => setFirst(0)} asides={asides} hold={hold} live={live} />
      </Fold>
    </>
  )
}

/**
 * The end of what a working session writes: a terminal's block cursor, and
 * how long it has worked, with the one thing that says why it writes nothing
 * now, where one does. A tool says so once its call has run a minute: until
 * then its name says nothing, as nearly every call of a coding agent is its
 * shell's. The cursor blinks while tmag hears from the agent; it stands
 * hollow, as an unfocused terminal's does, on a computer that does not
 * answer, whose clock stops with it, and where tmag has heard nothing for
 * long, which the words say as the guess it is, with the way to its screen.
 */
export function Cursor({ c, s, screen }: { c: Computer; s: Session; screen: (() => void) | undefined }) {
  const live = c.live.value
  const second = useSecond(live)
  const last = useRef(c.heard.value)
  if (live) last.current = second
  const at = last.current
  const view = c.view.value
  const pulse = c.pulse.value.value
  const ms = Math.max(0, hostNow(pulse, at) - Date.parse(s.since ?? ''))
  const waits = waitsFor(view, s).filter((t) => t.kind === 'final')
  const first = waits[0]?.s
  const doing = step(view, s, pulse, live, at)
  const quiet = doing?.kind === 'quiet'
  let why: ComponentChildren
  if (s.kind === 'background') why = 'in the background'
  else if (s.kind === 'compacting') why = 'compacting its context'
  else if (first)
    why = (
      <>
        waits for{' '}
        <a href={hash({ name: 'session', at: c.name, id: first.id })}>
          <Called c={c} s={first} here={s} />
        </a>
        {waits.length > 1 && ` and ${waits.length - 1} more`}
      </>
    )
  else if (quiet)
    why = (
      <>
        no word for <span class="num">{span(doing.ms)}</span>; it may be asking something{' '}
        {screen ? (
          <button type="button" onClick={screen}>
            on its screen
          </button>
        ) : (
          'on its screen'
        )}
      </>
    )
  else if (doing?.kind === 'subagents') why = helpers(s)
  else if (doing?.kind === 'call')
    why = (
      <>
        {doing.tool} for <span class="num">{span(doing.ms)}</span>
        {doing.more > 0 && `, ${doing.more} more`}
      </>
    )
  return (
    <p class={cls('cursor', (quiet || !live) && 'is-still')}>
      <span class="caret" aria-hidden="true" />
      <span class="cursor-text">
        Working{Number.isFinite(ms) && <span class="num"> {lasted(ms)}</span>}
        {why && <> · {why}</>}
      </span>
    </p>
  )
}
