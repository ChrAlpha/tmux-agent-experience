import type { ComponentChildren } from 'preact'
import { Fragment } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Computer } from '../../computer'
import type { Session, Turn } from '../../contract'
import { explain } from '../../explain'
import { hash } from '../../route'
import { among, type Held, held, lasted, merged, took } from '../../turns'
import { helpers, hostNow, span, step, waitsFor } from '../../view'
import { useSecond } from '../kit/clock'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { Icon } from '../kit/Icon'
import { say } from '../kit/say'
import { Called } from '../naming'
import type { Hold } from './follow'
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
  const [reading, setReading] = useState(false)
  all.current = merged(all.current, held(turn))
  const { from, updates } = all.current
  const read = async () => {
    if (reading || !turn.id) return
    setReading(true)
    try {
      const whole = await c.wholeTurn(id, turn.id)
      if (whole) all.current = merged(all.current, held(whole))
    } catch (e) {
      say(explain(e), true)
    } finally {
      setReading(false)
    }
  }
  return { from, updates, reading, read, partial: from > 0 || updates.some((u) => u.cut) }
}

type Way = ReturnType<typeof useWay>

// Written is what an agent wrote on its way, in the order it wrote it, in
// the type of its reply, with what stands among it.
function Written({
  way,
  first = 0,
  unfold,
  asides = [],
  hold,
  live = false,
}: {
  way: Way
  /** The first of what it wrote that shows. */
  first?: number
  /** Shows those before it. */
  unfold?: () => void
  asides?: readonly Aside[]
  hold: Hold
  live?: boolean
}) {
  const { from, updates, reading, read } = way
  const before = Math.max(first, from)
  const box = useRef<HTMLDivElement>(null)
  // What comes in over what shows leaves it where the person reads it.
  const put = useRef<(() => void) | undefined>(undefined)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only what comes in above moves what shows
  useLayoutEffect(() => {
    put.current?.()
    put.current = undefined
  }, [before])
  const earlier = async () => {
    put.current = hold(box.current?.querySelector('.way-text'))
    if (from) await read()
    unfold?.()
  }
  const texts = updates.slice(before - from).map((u, i, shown) => ({
    key: `text-${before + i}`,
    at: u.at,
    node: (
      <>
        <Markdown class={cls('way-text', live && i === shown.length - 1 && 'is-last')} src={u.text} />
        {u.cut && (
          <button type="button" class="way-more" disabled={reading} onClick={() => void read()}>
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
        <button type="button" class="way-more" disabled={reading} onClick={() => void earlier()}>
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
 * Writing is the text of a turn that runs, as far as its agent wrote it, and
 * what the turn was given and the person decided meanwhile where it came.
 */
export function Writing({
  c,
  id,
  turn,
  asides,
  hold,
}: {
  c: Computer
  id: string
  turn: Turn
  asides: readonly Aside[]
  hold: Hold
}) {
  const way = useWay(c, id, turn)
  const [first, setFirst] = useState(() => {
    const wrote = way.from + way.updates.length
    return wrote > most ? wrote - recent : 0
  })
  return <Written way={way} first={first} unfold={() => setFirst(0)} asides={asides} hold={hold} live />
}

/**
 * Written over a turn's reply, how long its agent worked on it, which opens
 * what it wrote on its way: open while there is no reply, as of a turn that
 * was stopped, whose only words these are. An answer that came at once says
 * nothing of its way.
 */
export function Worked({ c, id, turn, hold }: { c: Computer; id: string; turn: Turn; hold: Hold }) {
  const way = useWay(c, id, turn)
  const [asked, setAsked] = useState<boolean>()
  const open = asked ?? !turn.reply
  const ms = took(turn)
  const words = <>Worked{ms !== undefined && <span class="num"> {lasted(ms)}</span>}</>
  if (!way.from && !way.updates.length) return ms !== undefined && ms >= 60_000 ? <p class="worked">{words}</p> : null
  const toggle = async () => {
    if (!open && way.partial) await way.read()
    setAsked(!open)
  }
  return (
    <>
      <button
        type="button"
        class="worked"
        aria-expanded={open}
        aria-busy={way.reading || undefined}
        onClick={() => void toggle()}
      >
        {words}
        <Icon name="chev-r" size="sm" />
      </button>
      <Fold open={open}>
        <Written way={way} hold={hold} />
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
  const at = live ? second : c.heard.value || second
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
