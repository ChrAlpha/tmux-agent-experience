import type { ComponentChildren, Ref } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Computer, lastTurns } from '../../computer'
import type { Prompt, Request, Session, Turn, Update } from '../../contract'
import { explain, outcome } from '../../explain'
import { snippet, unprompted } from '../../places'
import { hash } from '../../route'
import { now, title } from '../../store'
import { counted, course, cursor, lasted, running, shown as shownOf, took, updateCount } from '../../turns'
import {
  ago,
  clock,
  cut,
  failure,
  find,
  hostNow,
  paneOf,
  run,
  span,
  status,
  step,
  stoppable,
  unwritten,
} from '../../view'
import { wide } from '../frame'
import { Button, IconButton } from '../kit/Button'
import { useSecond } from '../kit/clock'
import { cls } from '../kit/cls'
import { CopyLabel, showCopied } from '../kit/copy'
import { Fold } from '../kit/Fold'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Meta } from '../kit/Meta'
import { lasts, still } from '../kit/motion'
import { say } from '../kit/say'
import { Tag } from '../kit/Tag'
import { Called, worksOn } from '../naming'
import { Ask } from './Ask'
import { Arrive, In, Opened, useArrival } from './arrive'
import type { Decisions, Trace } from './Decision'
import { Markdown } from './Markdown'
import { byAgent, sender } from './sender'

// newest is what of the turns the person reads first: what the bar
// decides, what else the session asks, a prompt on its way, what the turn
// that runs does, else the last turn; not what of them leaves.
const newest = (doc: HTMLElement) =>
  staying(doc, '.ask.is-sel') ??
  staying(doc, '.asks') ??
  doc.querySelector('.p.is-sent') ??
  doc.querySelector('.progress') ??
  [...doc.querySelectorAll(':scope > section.turn')].at(-1) ??
  null

/** The first element a selector matches in what scrolls that does not leave, as an answered request does. */
const staying = (doc: HTMLElement, selector: string) =>
  [...doc.querySelectorAll(selector)].find((e) => !e.closest('[inert]')) ?? null

/**
 * follow brings the newest of what the turns show into view as the person
 * reads them: all of it, at the end, where it fits the room above the
 * island, else from its top; with no unit, the end. It moves only while
 * the person follows: they have not touched what scrolls since it last
 * moved, or they are at its end; `now` moves it whatever they did, as after
 * they sent something.
 */
type Follow = (unit?: Element | null, now?: boolean) => void

/**
 * hold keeps where an element shows, as the person scrolls, until what is
 * above it changes; it gives the way to put it back there once that
 * changed, which leaves what shows to the person.
 */
type Hold = (unit: Element | null | undefined) => () => void

// useFollow keeps what scrolls on the newest of what it shows. Nothing the
// page lays out depends on where it is scrolled to, so that scrolling
// never moves what it scrolls under. What it last brought into view stays
// there, as what it shows grows or its room changes, until the person
// touches it; at its end it stays at its end as its room changes, as a
// keyboard opens. What the page brings into view itself is there at once;
// what the person asks to see, they see it go to: from a screen away at
// most, easing as it comes, wherever it goes meanwhile; at once where they
// asked the system for less motion.
function useFollow(ref: { current: HTMLElement | null }) {
  const unit = useRef<Element | null>(null)
  const kept = useRef(true)
  const atEnd = useRef(true)
  const held = useRef<{ unit: Element; at: number } | null>(null)
  // The frame of a move the person asked for, while it goes.
  const glide = useRef(0)
  const [away, setAway] = useState(false)
  // offset is how far below the top of what scrolls an element shows.
  const offset = (el: HTMLElement, u: Element) => u.getBoundingClientRect().top - el.getBoundingClientRect().top
  const read = () => {
    const el = ref.current
    // A move the person asked for says where it goes as it starts, and
    // where it got once it is there.
    if (!el || glide.current) return
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
    setAway(!atEnd.current)
    if (held.current) held.current.at = offset(el, held.current.unit)
  }
  // to is where what scrolls shows a unit as follow does, or the end where
  // it is gone.
  const to = (el: HTMLElement, u: Element | null) => {
    const pad = getComputedStyle(el)
    const over = Number.parseFloat(pad.paddingTop)
    const under = Number.parseFloat(pad.paddingBottom)
    const shown = u?.isConnected ? u : null
    const top = shown ? shown.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0
    const end = el.scrollHeight - el.clientHeight
    const fits = !shown || el.scrollHeight - under - top <= el.clientHeight - over - under
    return fits ? end : Math.max(0, Math.min(end, top - over))
  }
  const place = (u: Element | null) => {
    const el = ref.current
    if (!el || glide.current) return
    el.scrollTop = to(el, u)
    read()
  }
  const stop = () => {
    cancelAnimationFrame(glide.current)
    glide.current = 0
  }
  const slide = (u: Element | null) => {
    const el = ref.current
    if (!el) return
    stop()
    if (still()) return place(u)
    const target = to(el, u)
    const room = el.clientHeight
    const from =
      Math.abs(target - el.scrollTop) > room ? target - Math.sign(target - el.scrollTop) * room : el.scrollTop
    el.scrollTop = from
    setAway(target < el.scrollHeight - el.clientHeight - 2)
    const ms = lasts(el, '--d-3')
    let start = 0
    const step = (now: number) => {
      start ||= now
      const p = Math.min(1, (now - start) / ms)
      el.scrollTop = from + (to(el, unit.current) - from) * (1 - (1 - p) ** 3)
      if (p < 1) glide.current = requestAnimationFrame(step)
      else {
        glide.current = 0
        read()
      }
    }
    glide.current = requestAnimationFrame(step)
  }
  const follow: Follow = (u = null, now = false) => {
    if (!now && !kept.current && !atEnd.current) return
    // What the page brings into view in place of what the person asked to
    // see is there at once.
    if (!now && u !== unit.current) stop()
    unit.current = u
    kept.current = true
    if (now) slide(u)
    else place(u)
  }
  // A browser may keep what shows in place itself as what is above it
  // changes, or not: where the element shows says how far to scroll.
  const hold: Hold = (u) => {
    const el = ref.current
    if (!el || !u) return () => {}
    const h = { unit: u, at: offset(el, u) }
    held.current = h
    return () => {
      if (held.current !== h) return
      held.current = null
      if (!u.isConnected) return
      kept.current = false
      el.scrollTop += offset(el, u) - h.at
      read()
    }
  }
  const latest = useRef({ place, read, stop })
  latest.current = { place, read, stop }
  // biome-ignore lint/correctness/useExhaustiveDependencies: it observes the one element it was given for as long as it lives
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const resized = new ResizeObserver((entries) => {
      if (atEnd.current && entries.some((e) => e.target === el)) latest.current.place(null)
      else if (kept.current) latest.current.place(unit.current)
      else latest.current.read()
    })
    const observe = () => {
      resized.disconnect()
      resized.observe(el)
      for (const child of el.children) resized.observe(child)
    }
    observe()
    const replaced = new MutationObserver(observe)
    replaced.observe(el, { childList: true })
    // The person's own touch lets go of what the page kept in view, and of
    // where it was going.
    const touched = () => {
      kept.current = false
      if (!glide.current) return
      latest.current.stop()
      latest.current.read()
    }
    const touches = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const t of touches) el.addEventListener(t, touched, { passive: true })
    return () => {
      latest.current.stop()
      replaced.disconnect()
      resized.disconnect()
      for (const t of touches) el.removeEventListener(t, touched)
    }
  }, [])
  return { follow, hold, away, read }
}

// Turns are a session's turns as a document: its last turns, and those
// before them the person asked for, a page at a time, from its top, which
// says where there are more: what each was given and what it answered,
// the latest whole and those before it a line each until the person opens
// one; then what the session does now, in the turn it runs: what it works
// on, what its agent wrote last on the way, what it asks; what the person
// decided from here; and what the page sent it that the turns do not show
// yet. It opens at the start of its last turn where that is longer than
// the room, else at its end, and follows what is newest while the person
// does. What comes in as the person reads comes in: it fades in as it
// rises a little into place, where what showed with the page, a lens or
// the first read of the turns is simply there.
export function Turns({
  c,
  id,
  s,
  d,
  request,
  shown,
  flying,
  screen,
}: {
  c: Computer
  id: string
  s: Session | undefined
  d: Decisions
  /** The request a link named. */
  request?: string
  /** How many times the person asked to see what the session asks. */
  shown: number
  /** What is on its way to the session. */
  flying: string | null
  /** Opens the session's screen, where a pane shows it. */
  screen: (() => void) | undefined
}) {
  const read = c.turnsOf(id).value
  const earlier = c.earlierOf(id).value
  const sent = c.sentTo(id).value
  const pane = useRef<HTMLDivElement>(null)
  const doc = useRef<HTMLDivElement>(null)
  const { follow, hold, away, read: scrolled } = useFollow(pane)
  const turns = read.value
  const all = turns ? shownOf(earlier, turns) : undefined
  // Turns read before those shown come in over the first, which stays
  // where it showed, the person reading on from there.
  const head = all?.[0]?.id
  const paging = useRef<{ head: string | undefined; put: () => void } | null>(null)
  useLayoutEffect(() => {
    const p = paging.current
    if (!p || p.head === head) return
    paging.current = null
    p.put()
  })
  // What mounts once the turns showed arrives, but for the turns before
  // them that the person asked to read.
  const showed = useRef(false)
  const paged = useRef(false)
  paged.current = !!paging.current && paging.current.head !== head
  const arrives = useRef(() => showed.current && !paged.current).current
  // The newest comes into view as it changes, where the person follows;
  // what the person just sent, or what they asked to see, whatever they read.
  const was = useRef<{ unit: Element | null; sent: number; flying: boolean; request?: string; shown: number }>({
    unit: null,
    sent: sent.length,
    flying: !!flying,
    request,
    shown,
  })
  useLayoutEffect(() => {
    const t = doc.current
    if (!t) return
    const unit = newest(t)
    const w = was.current
    const now = sent.length > w.sent || (!!flying && !w.flying) || request !== w.request || shown !== w.shown
    const moved = unit !== w.unit
    was.current = { unit, sent: sent.length, flying: !!flying, request, shown }
    if (moved || now) follow(unit, now)
  })
  // What the transcript holds may lag what tmag reported, and no event
  // follows: the reply of a turn a session ended, which Claude Code may
  // write after its Stop hook, or a prompt sent that no turn shows yet.
  // The turns are read again every second, three times for each.
  const lag = useRef({ key: '', left: 0 })
  useEffect(() => {
    if (!turns || !(sent.length || unwritten(s, turns))) return
    const key = `${s?.turn}/${sent[sent.length - 1]?.id}`
    if (lag.current.key !== key) lag.current = { key, left: 3 }
    if (!lag.current.left) return
    const again = setTimeout(() => {
      lag.current.left--
      c.loadTurns(id)
    }, 1000)
    return () => clearTimeout(again)
  }, [c, id, s, turns, sent])
  // The turns shown whole from the first read on: the last that ended and
  // any after it, of those it gave; and those the person opened since.
  const from = useRef<string | null>(null)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [reading, setReading] = useState(false)
  // more reads the turns before those shown, as the person asks: never as
  // they scroll.
  const more = () => {
    if (reading) return
    paging.current = { head, put: hold(doc.current?.querySelector(':scope > .turn')) }
    setReading(true)
    c.loadEarlier(id)
      .catch((e) => say(explain(e), true))
      .finally(() => setReading(false))
  }

  const pending: Pending[] = [
    ...sent.map((p): Pending => ({ text: p.text, sent: p.ended === false ? 'runs' : 'ended' })),
    ...(flying ? [{ text: flying, sent: 'sending' } as const] : []),
  ]
  // The last turn read is the one that runs, or asks, unless tmag names
  // another, which the transcript does not show yet: what it does now
  // follows it in place of its reply.
  const last = all?.[all.length - 1]
  const runs = all && c.can('read') ? running(s, last) : undefined
  // What the session asks, while it does: a request answered folds away as
  // the rest move up, all of them once it asks nothing, and what it asks
  // after it worked again comes in anew.
  const asking = !!s && s.state !== 'working' && (d.open.length > 0 || d.gone)
  const asked = useRef({ n: 0, on: false })
  if (asking && !asked.current.on) asked.current.n++
  asked.current.on = asking
  // What the session does now, what it works on in the turn it runs or
  // what it asks, ends the turns, whether or not they show its turn yet,
  // what its agent wrote last on the way between them.
  const working = s?.state === 'working'
  const doing = [
    working && <Progress key="progress" c={c} id={id} s={s} screen={screen} />,
    runs?.updates?.length && <Latest key={`latest-${runs.id}`} c={c} id={id} turn={runs} hold={hold} />,
    s && (
      <Fold key={`asks-${asked.current.n}`} open={asking}>
        <Asks c={c} s={s} d={d} />
      </Fold>
    ),
  ].filter((part) => !!part)

  // What follows the turns read, where they do not show the turn it is, is
  // a section of its own, their tail, until they do; that turn keeps it,
  // so that what showed in it stays where it showed, and only what is new
  // in the turn comes in: the first turn after the last read, or, as the
  // turns are first read, the turn that runs.
  const tail = useRef({ n: 0, alone: false, read: false, last: undefined as string | undefined }).current
  const kept = useRef(new Map<string, string>())
  if (all && tail.alone) {
    const at = all.findIndex((x) => x.id === tail.last)
    const next = !tail.read ? runs : tail.last === undefined ? all[0] : at >= 0 ? all[at + 1] : undefined
    if (next?.id && !kept.current.has(next.id)) {
      kept.current.set(next.id, `tail-${tail.n}`)
      tail.n++
    }
  }
  const keyOf = (turn: Turn, i: number) => kept.current.get(turn.id) ?? `t:${turn.id || i}`

  let loose = d.traces
  let unread: Error | undefined
  const parts: ComponentChildren[] = []
  if (!c.can('read') || !turns || !all) {
    // A session of a computer that has not answered since the page opened,
    // as one an alert or a reload links to, is not known yet: its turns are
    // read once the computer answers and shows it.
    const unknown = !s && !c.loaded.value && !c.live.value && !!c.problem.value
    parts.push(
      <p key="note" class={cls('doc-note', !!read.error && 'is-error')}>
        {!c.can('read')
          ? "tmag on this computer does not read a session's turns."
          : read.error
            ? explain(read.error)
            : unknown
              ? `Its turns show once ${title(c)} answers.`
              : 'Reading its turns…'}
      </p>,
    )
  } else {
    if (from.current === null && all.length) from.current = all[runs ? all.length - 2 : all.length - 1]?.id ?? ''
    // Those before it fold, and those read before the last read always.
    const at = from.current ? all.findIndex((t) => t.id === from.current) : -1
    const first = at >= 0 ? at : earlier.turns.length
    const shownTurns = new Set(all.map((t) => t.id))
    loose = d.traces.filter((t) => !t.turn || !shownTurns.has(t.turn))
    // At its top, the way to the turns before those shown, while there
    // are some; where tmag does not say whether there are, as one of 0.11.0
    // or before does not, that as many as a read gives may not be all.
    if (cursor(earlier, turns))
      parts.push(
        <div key="earlier" class="earlier">
          <Button kind="plain" size="sm" icon="up" busy={reading} onClick={more}>
            {reading ? 'Reading…' : 'Earlier turns'}
          </Button>
        </div>,
      )
    else if (earlier.more === undefined && turns.length >= lastTurns)
      parts.push(
        <p key="older" class="older">
          Its last {lastTurns} turns
        </p>,
      )
    all.forEach((turn, i) => {
      const traces = d.traces.filter((t) => t.turn === turn.id)
      parts.push(
        turn === runs ? (
          <Section
            key={keyOf(turn, i)}
            c={c}
            id={id}
            s={s}
            prompts={turn.prompts}
            pending={pending}
            traces={[...traces, ...loose]}
            doing={doing}
          />
        ) : (
          <Section
            key={keyOf(turn, i)}
            c={c}
            id={id}
            s={s}
            turn={turn}
            prompts={turn.prompts}
            traces={traces}
            last={turn === last}
            folded={i < first ? !opened.has(turn.id) : undefined}
            open={() => setOpened(new Set(opened).add(turn.id))}
          />
        ),
      )
    })
    if (!all.length && !(s?.state === 'working' || s?.state === 'blocked') && !pending.length)
      parts.push(
        <p key="none" class="doc-note">
          No turns yet.
        </p>,
      )
    // Why they were not read again, where the page's own line does not
    // say it, as it does of a computer that does not answer.
    if (c.live.value) unread = read.error
  }
  const alone = !runs && (pending.length > 0 || loose.length > 0 || working || asking)
  if (alone)
    parts.push(
      <Section
        key={`tail-${tail.n}`}
        c={c}
        id={id}
        s={s}
        prompts={[]}
        pending={pending}
        traces={loose}
        doing={doing}
      />,
    )
  if (unread)
    parts.push(
      <p key="unread" class="doc-note is-error">
        {explain(unread)}
      </p>,
    )
  useLayoutEffect(() => {
    paged.current = false
    tail.alone = alone
    if (!all) return
    showed.current = true
    tail.read = true
    tail.last = all.at(-1)?.id
  })
  return (
    <>
      <div class={cls(wide.value ? 'lens-pane' : 'p-body', 'turns')} ref={pane} onScroll={scrolled}>
        <div class="doc" ref={doc}>
          <Arrive.Provider value={arrives}>{parts}</Arrive.Provider>
        </div>
      </div>
      <div class={cls('to-end', away && 'is-away')} inert={!away || undefined}>
        <IconButton class="glass" icon="down" label="Go to the end" onClick={() => follow(null, true)} />
      </div>
    </>
  )
}

// Section is a turn in the turns: what it was given, with what the page
// sent that it is given next; what the person decided in it; and what it
// does now while it runs, or how it ended, which comes in as it ends. One
// before the last that ended is a line until the person opens it, which
// opens into the turn. With no turn, it is what follows the turns read.
function Section({
  c,
  id,
  s,
  turn,
  prompts,
  pending,
  traces,
  doing,
  last = false,
  folded,
  open,
}: {
  c: Computer
  id: string
  s: Session | undefined
  /** The turn, where it ended. */
  turn?: Turn
  prompts: readonly Prompt[]
  pending?: readonly Pending[]
  traces: readonly Trace[]
  /** What the session does now, in the turn it runs. */
  doing?: ComponentChildren[]
  last?: boolean
  /** Whether it shows as a line, where it is one before the last that ended. */
  folded?: boolean
  open?: () => void
}) {
  const a = useArrival()
  const whole = [
    <div key="band" class="band">
      <Prompts c={c} s={s} prompts={prompts} pending={pending} />
    </div>,
    ...traces.map((t) => <Decided key={t.request} t={t} />),
    doing ??
      (turn && (
        <In key="ended" class="ended">
          <Ended c={c} id={id} s={s} turn={turn} last={last} />
        </In>
      )),
  ]
  return (
    <section class={cls('turn', folded && 'is-folded', a.fresh && 'is-in')}>
      <Arrive.Provider value={a.within}>
        {folded === undefined || !turn || !open ? (
          whole
        ) : (
          <>
            <Fold open={folded}>
              <Line c={c} s={s} turn={turn} open={open} />
            </Fold>
            <Fold open={!folded}>
              <Opened>{whole}</Opened>
            </Fold>
          </>
        )}
      </Arrive.Provider>
    </section>
  )
}

/** A prompt the page sent that the turns do not show yet, and how it fares. */
interface Pending {
  text: string
  sent: 'ended' | 'runs' | 'sending'
}

// Prompts are what a turn was given, in the order it was given them, and
// what the page sent that it is given next: each of those takes the place,
// and the element, of the prompt the turn shows once it does, so that it
// stays where it is as it goes, is sent and shows in its turn.
function Prompts({
  c,
  s,
  prompts,
  pending = [],
}: {
  c: Computer
  s: Session | undefined
  prompts: readonly Prompt[]
  pending?: readonly Pending[]
}) {
  const all = [
    ...prompts.map((p) => ({ p, sent: undefined })),
    ...pending.map(({ text, sent }) => ({ p: { text }, sent })),
  ]
  return (
    <>
      {all.map(({ p, sent }, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a turn's prompts only grow at its end, by what the page sent
        <Said key={j} c={c} s={s} p={p} mid={j > 0} sent={sent} />
      ))}
    </>
  )
}

// Decided is what the person decided from this page in a turn, a quiet
// line: what it was, how they decided, and the note that went with it.
function Decided({ t }: { t: Trace }) {
  const a = useArrival()
  return (
    <p class={cls('decided', a.fresh && 'is-in')}>
      <Icon name={t.allow ? 'check' : 'x'} size="sm" />
      <span class="dec-main">
        {t.what ? (
          <>
            {t.done} <b>{t.what.tool}</b>
            {t.what.detail && <span class={cls(t.what.code && 'mono')}>{t.what.detail}</span>}
          </>
        ) : (
          t.done
        )}
      </span>
      {t.note && <span class="dec-note">“{t.note}”</span>}
    </p>
  )
}

// Asks are what a session asks, each request it waits on that the page has
// not answered, in the order it asked them: one answered folds away, and
// those after it move up.
function Asks({ c, s, d }: { c: Computer; s: Session; d: Decisions }) {
  const seen = useRef(new Map<string, Request>())
  for (const r of d.open) seen.current.set(r.id, r)
  const open = new Set(d.open.map((r) => r.id))
  return (
    <div class="asks">
      {d.gone && <p class="doc-note">The request this link names is no longer open.</p>}
      {[...seen.current.values()].map((r) => (
        <Fold key={r.id} open={open.has(r.id)}>
          <Ask c={c} s={s} r={r} d={d} selected={r === d.target} />
        </Fold>
      ))}
    </div>
  )
}

// Who is what an eyebrow over a prompt says of who wrote it: the person,
// the agent that sent it, by what the page calls its session, or a
// background task of the session's own.
function Who({ c, s, p }: { c: Computer; s: Session | undefined; p: Prompt }) {
  if (!p.from && !byAgent(p)) return <>You</>
  if (p.from === 'task')
    return (
      <>
        <Icon name="clock" size="xs" />
        Task
      </>
    )
  if (p.from && p.from !== 'peer') return <>{p.from}</>
  const by = sender(p.text)
  if (!by) return <>An agent</>
  const other = by.session ? find(c.view.value, by.session) : undefined
  return other ? (
    <>
      <span class="p-who">
        <Called c={c} s={other} here={s} />
      </span>
      <span class="dot">·</span>
      <Tag agent={by.agent} />
    </>
  ) : (
    <Tag agent={by.agent} />
  )
}

// Said is a prompt of a turn, or one the page sent that no turn shows yet,
// muted until one does: under an eyebrow that says who wrote it, and
// whether it came in the middle of the turn, or how what the page sent
// fares, as the person wrote it. A long one folds until the person opens
// it.
function Said({
  c,
  s,
  p,
  mid = false,
  sent,
}: {
  c: Computer
  s: Session | undefined
  p: Prompt
  mid?: boolean
  /** How a prompt the page sent fares: on its way, or sent to a session whose turn had ended, or ran. */
  sent?: 'ended' | 'runs' | 'sending'
}) {
  const [open, setOpen] = useState(false)
  const a = useArrival()
  const peer = byAgent(p)
  const text = peer ? unprompted(p.text) : p.text
  const long = text.length > 600 || text.split('\n').length > 12
  const reply = peer && sender(p.text)?.reply
  const sub =
    sent === 'sending'
      ? 'sending…'
      : sent
        ? `sent, ${sent === 'ended' ? 'it starts a turn with this' : 'it reads this at its next step'}`
        : reply
          ? 'reply'
          : mid
            ? 'mid-turn'
            : ''
  return (
    <div
      class={cls(
        'p',
        (peer || p.from) && 'is-from',
        sent && 'is-sent',
        long && !open && 'is-folded',
        a.fresh && 'is-in',
      )}
    >
      <p class="p-tag">
        <Who c={c} s={s} p={p} />
        {sub && <span class="p-sub">· {sub}</span>}
      </p>
      <div class="p-text">{text || '(no text)'}</div>
      {long && (
        <button class="p-more" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
          <Icon name="chev-d" size="sm" />
        </button>
      )}
    </div>
  )
}

// lead is the first words of a reply's first paragraph of prose: not a
// block of code, nor a table.
const lead = (reply: string) =>
  snippet(reply.split(/\n\s*\n/).find((p) => p.trim() && !/^\s*(```|~~~|\|)/.test(p)) ?? '', 200)

// Line is a turn before the last that ended, in a line: who asked what,
// and how long it took, where tmag says, and the first words of what it
// answered, which opens into the whole turn.
function Line({ c, s, turn, open }: { c: Computer; s: Session | undefined; turn: Turn; open: () => void }) {
  const p = turn.prompts[0]
  const asked = p ? (byAgent(p) ? unprompted(p.text) : p.text).split('\n').find((l) => l.trim()) : ''
  const ms = took(turn)
  return (
    <button type="button" class="turn-c" aria-expanded="false" onClick={open}>
      <span class="tc-1">
        <Icon name="chev-r" size="sm" class="i-dim" />
        {p && (
          <span class="tc-tag">
            <Who c={c} s={s} p={p} />
          </span>
        )}
        <span class="tc-p">{asked || '(no text)'}</span>
        {ms !== undefined && <span class="tc-t num">{lasted(ms)}</span>}
      </span>
      <span class="tc-2">{lead(turn.reply) || (c.stopped(s?.id ?? '', turn.id) ? 'Stopped' : 'No reply')}</span>
    </button>
  )
}

// Ended is how a turn ended: what the agent answered, or that it answered
// nothing, as when the person stopped it; why it failed, where it did; and
// how it went.
function Ended({
  c,
  id,
  s,
  turn,
  last,
}: {
  c: Computer
  id: string
  s: Session | undefined
  turn: Turn
  last: boolean
}) {
  const failed = !!s && s.state === 'idle' && s.kind === 'error' && s.turn === turn.id
  const why = failed && s ? failure(s) : ''
  return (
    <>
      {turn.reply ? (
        <Reply c={c} id={id} turn={turn} last={last} />
      ) : (
        !failed && <p class="marker">{c.stopped(id, turn.id) ? 'Stopped' : 'No reply'}</p>
      )}
      {failed && (
        <p class="marker is-failed">
          <Glyph kind="failed" label={false} />
          {why ? `Failed: ${why}` : 'Failed'}
        </p>
      )}
      <Course c={c} id={id} turn={turn} />
    </>
  )
}

// useTimeline says whether the updates of a turn show as a timeline, and
// which: opening it reads the turn whole, since a read of the turns cuts
// each update and does not say so, and reads it again while it shows as a
// turn that runs writes more.
function useTimeline(c: Computer, id: string, turn: Turn) {
  const [open, setOpen] = useState(false)
  const [whole, setWhole] = useState<readonly Update[]>()
  const [reading, setReading] = useState(false)
  const count = updateCount(turn)
  const readWhole = () => {
    setReading(true)
    return c
      .wholeTurn(id, turn.id)
      .then(
        (w) => {
          if (w) setWhole(w.updates ?? [])
          return true
        },
        (e) => {
          say(explain(e), true)
          return false
        },
      )
      .finally(() => setReading(false))
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: it reads again only as the turn writes more
  useEffect(() => {
    if (open && whole && whole.length < count) void readWhole()
  }, [open, count])
  const toggle = () => {
    if (reading) return
    if (open || !turn.id) setOpen(!open)
    else void readWhole().then((read) => read && setOpen(true))
  }
  return { open, reading, count, updates: whole ?? turn.updates ?? [], toggle }
}

type TimelineState = ReturnType<typeof useTimeline>

// Timeline is the updates of a turn, oldest first, each under the time its
// agent wrote it, where tmag says; one its agent writes while it shows
// comes in.
function Timeline({ updates }: { updates: readonly Update[] }) {
  const a = useArrival()
  return (
    <ol class={cls('tl', a.fresh && 'is-in')}>
      <Arrive.Provider value={a.within}>
        {updates.map((u, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a turn's updates only grow at its end
          <Step key={i} u={u} />
        ))}
      </Arrive.Provider>
    </ol>
  )
}

// Step is an update in a timeline.
function Step({ u }: { u: Update }) {
  const a = useArrival()
  return (
    <li class={cls('up', a.fresh && 'is-in')}>
      {u.at && (
        <time class="up-at num" dateTime={u.at}>
          {clock(Date.parse(u.at))}
        </time>
      )}
      <Markdown class="up-text" src={u.text} />
    </li>
  )
}

// LastUpdate is what the agent of a turn that runs wrote last on its way,
// a few lines of it, which comes in as it writes another.
function LastUpdate({ text }: { text: string }) {
  const a = useArrival()
  return <Markdown class={cls('up-text is-clamped', a.fresh && 'is-in')} src={text} />
}

// Latest is what the agent of a turn that runs wrote last on its way to
// its reply, a few lines of it; under it, how long ago by the computer's
// clock and how many updates it wrote, the way to all of them, which show
// over it as a timeline, the way staying where the person found it. It
// comes in with the turn's first update, and what shows over the way comes
// in as it changes.
function Latest({ c, id, turn, hold }: { c: Computer; id: string; turn: Turn; hold: Hold }) {
  const a = useArrival()
  const t = useTimeline(c, id, turn)
  const way = useRef<HTMLButtonElement>(null)
  // Once the timeline opens or closes, the way goes back where it was.
  const put = useRef<{ open: boolean; put?: () => void }>({ open: t.open })
  useLayoutEffect(() => {
    if (put.current.open === t.open) return
    put.current.put?.()
    put.current = { open: t.open }
  })
  const latest = turn.updates?.at(-1)
  if (!latest) return null
  const age = latest.at ? ago(latest.at, hostNow(c.pulse.value.value, now.value)) : ''
  return (
    <div class={cls('updates is-live', a.fresh && 'is-in')}>
      <Arrive.Provider value={a.within}>
        {t.open ? <Timeline key="all" updates={t.updates} /> : <LastUpdate key={t.count} text={latest.text} />}
        <Way
          t={t}
          parts={[age, counted(turn)]}
          way={way}
          toggle={() => {
            put.current.put = hold(way.current)
            t.toggle()
          }}
        />
      </Arrive.Provider>
    </div>
  )
}

// Course is how a turn that ended went, in a quiet line after its reply,
// the parts tmag says: how long it took, and how many updates its agent
// wrote on the way, which open as a timeline under it.
function Course({ c, id, turn }: { c: Computer; id: string; turn: Turn }) {
  const t = useTimeline(c, id, turn)
  const parts = course(turn)
  if (!parts.length) return null
  return (
    <div class="course">
      <Way t={t} parts={parts} />
      <Fold open={t.open}>
        <Opened>
          <div class="updates">
            <Timeline updates={t.updates} />
          </div>
        </Opened>
      </Fold>
    </div>
  )
}

// Way is the quiet line under what a turn's agent wrote on its way, or
// after a reply, that says how the turn goes or went, and opens the
// updates its agent wrote as a timeline, read whole: wherever an update
// shows in part, the way to all of it is beside it. A line of text where
// it wrote none.
function Way({
  t,
  parts,
  way,
  toggle = t.toggle,
}: {
  t: TimelineState
  parts: string[]
  way?: Ref<HTMLButtonElement>
  toggle?: () => void
}) {
  const text = <Meta class="course-text num" parts={parts} />
  if (!t.count) return <p class="course-line">{text}</p>
  return (
    <button
      ref={way}
      type="button"
      class="course-line"
      aria-expanded={t.open}
      aria-busy={t.reading || undefined}
      onClick={toggle}
    >
      {t.reading ? 'Reading…' : text}
      <Icon name="chev-d" size="sm" />
    </button>
  )
}

// whole reads the reply of a turn whole, which a read of the turns cut at
// 16 KiB: as tmag reads the turn whole, or, from a tmag that reads none
// whole, as it reads the last reply, while that is this turn's: undefined
// where it reads neither.
async function whole(c: Computer, id: string, turn: Turn, last: boolean): Promise<string | undefined> {
  if (!turn.id) return undefined
  const read = await c.wholeTurn(id, turn.id)
  if (read) return read.reply
  return last ? c.reply(id, turn.id) : undefined
}

// Reply is what an agent answered, as Markdown, with a way to copy it as it
// wrote it, where the browser lets the page write to the clipboard. A reply
// tmag cut at 16 KiB shows all of it once the person asks, where tmag reads
// it whole, under where they read, and is copied whole there; else what
// shows is copied, which says it is cut.
function Reply({ c, id, turn, last }: { c: Computer; id: string; turn: Turn; last: boolean }) {
  // The reply as read whole once the person asked to see all of it.
  const [all, setAll] = useState<string>()
  const [reading, setReading] = useState(false)
  const text = all ?? turn.reply
  const copies = typeof navigator.clipboard?.writeText === 'function'
  const short = all === undefined && cut(turn)
  // Where tmag refused to read a turn whole, only the last turn's reply is.
  const more = short && !!turn.id && (last || c.wholes.value)
  const show = () => {
    if (reading) return
    setReading(true)
    whole(c, id, turn, last)
      .then(
        (t) => {
          if (t === undefined) return say('tmag on this computer reads only its first 16 KiB.', true)
          setAll(t)
        },
        (e) => say(explain(e), true),
      )
      .finally(() => setReading(false))
  }
  // A cut reply is read whole where it can be; the clipboard is written
  // within the press, as Safari requires, with what the read gives once it
  // does.
  const copy = (e: MouseEvent) => {
    const button = e.currentTarget as HTMLElement
    const read = short ? whole(c, id, turn, last).catch(() => undefined) : Promise.resolve(text)
    const copied = read.then((t) => t ?? text)
    const written =
      short && typeof ClipboardItem === 'function' && typeof navigator.clipboard.write === 'function'
        ? navigator.clipboard.write([
            new ClipboardItem({ 'text/plain': copied.then((t) => new Blob([t], { type: 'text/plain' })) }),
          ])
        : copied.then((t) => navigator.clipboard.writeText(t))
    written.then(
      () =>
        read.then((t) => {
          showCopied(button)
          say(t === undefined ? 'Copied its first 16 KiB: tmag cut the rest.' : 'Copied')
        }),
      () => say('The browser did not let the page copy it.', true),
    )
  }
  // Copy follows the last reply, and a long one, where it is worth a line:
  // a short reply's folds away as another turn comes after it.
  const long = text.length > 280 || text.split('\n').length > 3
  const copied = copies && (last || long)
  return (
    <>
      <Markdown class="reply" src={text} />
      <Fold open={more || copied}>
        <div class="reply-foot">
          {more && (
            <Button kind="plain" size="sm" icon="down" busy={reading} aria-label="Show all of the reply" onClick={show}>
              {reading ? 'Reading…' : 'Show all'}
            </Button>
          )}
          {copied && (
            <Button kind="plain" size="sm" aria-label="Copy the reply" onClick={copy}>
              <CopyLabel />
            </Button>
          )}
        </div>
      </Fold>
    </>
  )
}

// elapsed is how long a state has lasted, to the second while short.
function elapsed(since: string | undefined, at: number): string {
  const s = Math.max(0, Math.floor((at - Date.parse(since ?? '')) / 1000))
  if (!Number.isFinite(s)) return ''
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

// Progress is what a working session does, in the turn it works on or in
// the background tasks a turn left running as it ended, in a row: what it
// says it works on, as its pane's title says, the call it runs, and for how
// long; where a pane shows it, the row opens its screen; and the way to stop
// a turn that runs. Where tmag has heard nothing from it for long, with no
// tool running, it says so, as the guess it is.
function Progress({ c, id, s, screen }: { c: Computer; id: string; s: Session; screen: (() => void) | undefined }) {
  const a = useArrival()
  const at = useSecond(true)
  const pulse = c.pulse.value.value
  const said = worksOn(c, s, !!screen)
  const doing = step(c.view.value, s, pulse, c.live.value, at)
  const quiet = doing?.kind === 'quiet'
  const call = doing && !quiet ? doing.text : run(pulse, s)?.calls.at(-1)?.tool
  const [stopping, setStopping] = useState(false)
  const stop = () => {
    setStopping(true)
    c.act({ verb: 'interrupt', target: id })
      .then(
        () => say('Interrupt sent'),
        (e) => say(outcome(e, 'interrupt', s), true),
      )
      .finally(() => setStopping(false))
  }
  const line = (
    <>
      <span class="pr-tool">{said || status(s)}</span>
      {call && (
        <>
          <span class="pr-sep">·</span>
          <span class="pr-detail">{call}</span>
        </>
      )}
      <span class="pr-sep">·</span>
      <span class="pr-time num">{elapsed(s.since, at)}</span>
    </>
  )
  return (
    <div class={cls('progress', quiet && 'is-quiet', a.fresh && 'is-in')}>
      <Glyph kind={quiet ? 'quiet' : 'working'} label={false} />
      {screen && paneOf(c.view.value, s) ? (
        <a
          class="pr-line"
          href={hash({ name: 'session', at: c.name, id, view: 'screen' })}
          title="Open its screen"
          onClick={(e) => {
            e.preventDefault()
            screen()
          }}
        >
          <span class="pr-text">{line}</span>
          <Icon name="chev-r" size="sm" class="i-dim" />
        </a>
      ) : (
        <span class="pr-line">
          <span class="pr-text">{line}</span>
        </span>
      )}
      {stoppable(s) && c.can('interrupt') && (
        <Button size="sm" icon="stop" class="pr-stop" busy={stopping} disabled={!c.live.value} onClick={stop}>
          Stop
        </Button>
      )}
      {quiet && doing && (
        <p class="pr-note">
          tmag has heard nothing from it for {span(doing.ms, true)} and no tool runs. It may be thinking, or asking
          something on its screen that tmag cannot see.
        </p>
      )}
    </div>
  )
}
