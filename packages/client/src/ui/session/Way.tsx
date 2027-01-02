import type { ComponentChildren, RefObject } from 'preact'
import { Fragment } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Computer } from '../../computer'
import type { Session, Turn } from '../../contract'
import { explain } from '../../explain'
import { hash } from '../../route'
import { among, filled, type Held, held, lasted, merged, took } from '../../turns'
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
  const all = useRef<Held | undefined>(undefined)
  const given = useRef(held(turn))
  const [reading, setReading] = useState(false)
  // How far the turn was written as its last text, one a read of the turns
  // cuts, was read whole: its agent may add to that text, which the cut one
  // does not show, so it is read again once the turn was written further.
  const [upTo, setUpTo] = useState<string>()
  given.current = held(turn)
  all.current = merged(all.current, given.current)
  const { from, updates } = all.current
  const read = async () => {
    if (reading || !turn.id) return
    setReading(true)
    try {
      const whole = await c.wholeTurn(id, turn.id)
      if (whole) {
        const got = held(whole)
        all.current = filled(all.current ?? given.current, got)
        const last = got.from + got.updates.length - 1
        setUpTo(given.current.updates[last - given.current.from]?.cut ? whole.until : undefined)
      }
    } catch (e) {
      say(explain(e), true)
    } finally {
      setReading(false)
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: it reads again only as the turn is written further
  useEffect(() => {
    if (upTo && Date.parse(turn.until ?? '') > Date.parse(upTo)) void read()
  }, [upTo, turn.until])
  return { from, updates, reading, read, partial: from > 0 || updates.some((u) => u.cut) }
}

// Written is what an agent wrote on its way, in the order it wrote it, in
// the type of its reply, with what stands among it.
function Written({
  way,
  box,
  first,
  unfold,
  asides = [],
  hold,
  live,
}: {
  way: ReturnType<typeof useWay>
  box: RefObject<HTMLDivElement | null>
  /** The first of what it wrote that shows. */
  first: number
  /** Shows those before it. */
  unfold: () => void
  asides?: readonly Aside[]
  hold: Hold
  live: boolean
}) {
  const { from, updates, reading } = way
  const before = Math.max(first, from)
  // What a whole read brings in over the text the person reads leaves it
  // where they read it.
  const [back, setBack] = useState<{ put: () => void }>()
  useLayoutEffect(() => back?.put(), [back])
  const show = async (text: Element | null | undefined, earlier = false) => {
    const put = hold(text)
    if (!earlier || from) await way.read()
    if (earlier) unfold()
    setBack({ put })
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

/**
 * Way is what a turn's agent wrote on its way: the turn's text while it runs,
 * with what the turn was given and the person decided meanwhile where it
 * came. Once it ended, how long its agent worked on it, over its reply, which
 * opens what it wrote. That is open from the start while there is no reply,
 * as of a turn that was stopped, whose only words these are, and where the
 * turn ended under a person who read it, for whom it stays where they read
 * it. An answer that came at once says nothing of its way.
 */
export function Way({
  c,
  id,
  turn,
  live,
  asides,
  reader,
}: {
  c: Computer
  id: string
  turn: Turn
  /** Whether the turn runs. */
  live: boolean
  asides?: readonly Aside[]
  reader: Reader
}) {
  const way = useWay(c, id, turn)
  const wrote = way.from + way.updates.length
  const [first, setFirst] = useState(live && wrote > most ? wrote - recent : 0)
  const box = useRef<HTMLDivElement>(null)
  // What shows is measured as it was before the turn that ended is drawn.
  const ran = useRef({ live, read: false, put: () => {} }).current
  if (ran.live && !live) {
    const text = reader.reads(box.current?.querySelectorAll('.way-text') ?? [])
    ran.read = !!text
    ran.put = reader.hold(text)
  }
  ran.live = live
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it put back stays as the person scrolls on
  useLayoutEffect(() => ran.put(), [live])
  const [asked, setAsked] = useState<boolean>()
  const opens = live || ran.read || !turn.reply
  const open = live || (asked ?? opens)
  const ms = took(turn)
  const words = <>Worked{ms !== undefined && <span class="num"> {lasted(ms)}</span>}</>
  if (!live && !wrote) return ms !== undefined && ms >= 60_000 ? <p class="worked">{words}</p> : null
  const toggle = async () => {
    if (!open && way.partial) await way.read()
    setFirst(0)
    setAsked(!open)
  }
  return (
    <>
      {!live && (
        <button
          key="worked"
          type="button"
          class="worked"
          aria-expanded={open}
          aria-busy={way.reading || undefined}
          onClick={() => void toggle()}
        >
          {words}
          <Icon name="chev-r" size="sm" />
        </button>
      )}
      {/* It folds as the person presses; what closes as the reply comes is simply gone. */}
      <Fold key={`opens-${opens}`} open={open}>
        <Written
          way={way}
          box={box}
          first={first}
          unfold={() => setFirst(0)}
          asides={asides}
          hold={reader.hold}
          live={live}
        />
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
