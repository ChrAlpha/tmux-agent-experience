import { signal } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { supportsRefusalNote } from '../../agents'
import type { Computer } from '../../computer'
import type { Request, Session } from '../../contract'
import { answered, outcome } from '../../explain'
import {
  type Answer,
  answerOf,
  answers,
  asked,
  label,
  permission,
  ready,
  unanswerable,
  unanswered,
  words,
} from '../../requests'
import { hash, type View } from '../../route'
import { go, nextAfter, reviewing, route, title } from '../../store'
import { agentName, asOf, can, hostNow } from '../../view'
import { wide } from '../frame'
import { mod, useChords, useKeys } from '../keys'
import { Button, IconButton } from '../kit/Button'
import { cls } from '../kit/cls'
import { focusOn, nowhere } from '../kit/focus'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Island, useGuard } from '../kit/Island'
import { say } from '../kit/say'
import { Ask } from './Ask'
import { onward } from './review'

/** A decision the person made from this page, which the turn it was made in keeps as a line. */
export interface Trace {
  request: string
  /** The turn the session ran as the person decided, and when by its computer's clock. */
  turn: string | undefined
  at: string
  allow: boolean
  /** What became of it, as the page said it. */
  done: string
  /** What a permission let run or refused, as the bar said it. */
  what?: { tool: string; detail: string; code: boolean }
  note: string
}

// What the person decided from this page, by session, for as long as the
// page lives: what tmag reports of a request says nothing of how it went.
const traced = signal<ReadonlyMap<string, readonly Trace[]>>(new Map())

/** What the person is deciding of a session: the request they chose, what they picked and wrote for each, and the note they write with a refusal. */
interface Deciding {
  chosen: string | undefined
  given: Readonly<Record<string, readonly Answer[]>>
  noted: { id: string; text: string } | null
}

// What the person is deciding, by session, for as long as the page lives:
// it outlives the page that shows it, as when the window's room changes the
// layout under it, and waits for the person when they come back.
const deciding = signal<ReadonlyMap<string, Deciding>>(new Map())
const blank = (chosen?: string): Deciding => ({ chosen, given: {}, noted: null })
function keep(key: string, change: (was: Deciding) => Partial<Deciding>) {
  const was = deciding.peek().get(key) ?? blank()
  deciding.value = new Map(deciding.peek()).set(key, { ...was, ...change(was) })
}

/** What a session asks the person and what they have said of it so far, shared by its asks and its bar. */
export interface Decisions {
  /** What it asks that this page has not answered. */
  open: readonly Request[]
  /** The request the bar decides. */
  target: Request | undefined
  /** Whether the request a link names is no longer open, and was not answered here. */
  gone: boolean
  choose(id: string): void
  answersOf(r: Request): readonly Answer[]
  answer(r: Request, question: number, a: Answer): void
  /** The note that goes with a refusal of the target while the person writes one; null while they do not. */
  note: string | null
  setNote(text: string | null): void
  /** The decision on its way, if one is. */
  busy: 'allow' | 'deny' | null
  decide(r: Request, decision: 'allow' | 'deny', extra?: { message?: string; answers?: Record<string, string> }): void
  traces: readonly Trace[]
  /** Whether tmag carries the person's answers to the session, and the computer serves them. */
  answerable: boolean
}

// useDecisions holds what a session asks the person: the requests it waits
// on that this page has not answered, read again whenever the watch reports
// it; the one the bar decides, the one a link names first; what the person
// picked and wrote for each while they decide; and what became of each.
// Once nothing more of the session waits, review goes on to what waits
// next, rising, or after the last back where it began; out of review, what
// the page says offers the next.
export function useDecisions(c: Computer, s: Session | undefined, request: string | undefined): Decisions {
  const decided = c.decided.value
  const open = s?.state === 'blocked' ? s.requests.filter((r) => !decided.has(r.id)) : []
  const key = `${c.name}\u0000${s?.id}`
  const { chosen, given, noted } = deciding.value.get(key) ?? blank(request)
  // A link that names a request chooses it; the person's choice since is
  // named in its place, so the address says what the bar decides as the
  // page draws the session anew, its layout changing, and following a
  // link to a request chooses it again.
  useEffect(() => {
    if (request) keep(key, () => ({ chosen: request }))
  }, [key, request])
  const target = open.find((r) => r.id === chosen) ?? open[0]
  const gone = !!s && !!request && !open.some((r) => r.id === request) && !decided.has(request)
  // A request is read again whenever the watch reports its session or reconnects.
  const live = c.live.value
  useEffect(() => {
    if (!s || !live) return
    for (const r of s.state === 'blocked' ? s.requests : []) if (!c.decided.value.has(r.id)) c.loadRequest(s.id, r.id)
  }, [c, s, live])
  const [busy, setBusy] = useState<Decisions['busy']>(null)

  async function decide(
    r: Request,
    decision: 'allow' | 'deny',
    extra: { message?: string; answers?: Record<string, string> } = {},
  ) {
    if (busy || !s) return
    setBusy(decision)
    // Before it is on its way: the agent may write on before the page hears back.
    const at = new Date(hostNow(c.pulse.peek().value, Date.now())).toISOString()
    try {
      await c.act({ verb: 'answer', target: s.id, request: r.id, decision, ...extra })
    } catch (e) {
      setBusy(null)
      say(outcome(e, 'answer', s), true)
      return
    }
    setBusy(null)
    keep(key, ({ given: { [r.id]: _, ...rest } }) => ({ given: rest, noted: null }))
    const input = c.requestOf(r.id).value.value?.input
    const l = label(r, input)
    const done = answered(r, decision, extra.answers)
    const trace: Trace = {
      request: r.id,
      turn: s.turn,
      at,
      allow: decision === 'allow',
      done,
      ...(permission(r) ? { what: { tool: l.kind, detail: l.detail, code: l.code } } : {}),
      note: extra.message ?? '',
    }
    traced.value = new Map(traced.value).set(key, [...(traced.value.get(key) ?? []), trace])
    if (open.some((o) => o.id !== r.id)) {
      say(done)
      return
    }
    if (reviewing.value) {
      say(done)
      onward(c, s.id)
      return
    }
    const next = nextAfter(c, s.id)
    say(
      done,
      false,
      next ? { label: 'Next', href: hash({ name: 'session', at: next.c.name, id: next.s.id }) } : undefined,
    )
  }

  return {
    open,
    target,
    gone,
    choose: (id) => {
      keep(key, () => ({ chosen: id }))
      const r = route.peek()
      if (r.name === 'session' && r.request && r.request !== id) go({ ...r, request: id }, { replace: true })
    },
    answersOf: (r) => given[r.id] ?? [],
    answer: (r, q, a) =>
      keep(key, ({ given: all }) => {
        const list = [...(all[r.id] ?? [])]
        list[q] = a
        return { given: { ...all, [r.id]: list } }
      }),
    note: noted && target && noted.id === target.id ? noted.text : null,
    setNote: (text) => keep(key, () => ({ noted: text === null || !target ? null : { id: target.id, text } })),
    busy,
    decide: (r, decision, extra) => void decide(r, decision, extra),
    traces: traced.value.get(key) ?? [],
    answerable: !!s && can(s, 'answer'),
  }
}

// What the person writes with a refusal, as each kind of request asks it.
const placeholders = (r: Request, agent: string) =>
  r.kind === 'question'
    ? `Tell ${agent} why you are declining (optional)`
    : r.kind === 'plan'
      ? 'What should change in the plan? (optional)'
      : `Tell ${agent} why (optional)`

/** Whether what a session asks shows whole over its screen or its changes, which the strip or the collapsed bar opens. */
export interface Panel {
  expanded: boolean
  set(expanded: boolean): void
}

// usePanel holds whether the panel that decides in place is open: over a
// lens that does not show what the session asks, while it asks something.
// The turns show it themselves, so going there closes it.
export function usePanel(lens: 'turns' | View, r: Request | undefined): Panel {
  const [expanded, set] = useState(false)
  const holds = lens !== 'turns' && !!r
  useLayoutEffect(() => {
    if (!holds) set(false)
  }, [holds])
  return { expanded: expanded && holds, set }
}

/** What the bar says of a request and whether it can be decided now, for the bar and the strip over a phone's keys. */
function useBar(c: Computer, d: Decisions, r: Request) {
  const doc = c.requestOf(r.id).value
  const input = doc.value?.input
  const qs = r.kind === 'question' ? asked(input) : undefined
  const given = d.answersOf(r)
  const all = qs ? answers(qs, given) : undefined
  const done = qs ? qs.filter((_, i) => answerOf(given[i] ?? unanswered)).length : 0
  // Nothing on the computer can carry an answer to it any more: the
  // agent's own dialog still waits, on its screen.
  const stranded = unanswerable(doc.error)
  return { label: label(r, input, done), all, qs, ready: ready(r, doc), stranded, live: c.live.value }
}

// What a request is, in a line: its kind, and what of it the bar shows,
// which the panel shows whole.
function Said({ kind, detail, code }: { kind: string; detail?: string; code?: boolean }) {
  return (
    <>
      <Glyph kind="blocked" label={false} />
      <span class="db-kind">{kind}</span>
      {detail && <span class={cls('db-detail', code && 'mono')}>{detail}</span>}
    </>
  )
}

// Off is what the bar says of a computer that does not answer, in place of
// what it would decide there.
const Off = ({ c }: { c: Computer }) => (
  <span class="db-label db-off">
    <span class="hdot is-off" aria-hidden="true" />
    <span>
      {title(c)} is not answering{c.heard.value ? ` · ${asOf(c.heard.value)}` : ''}
    </span>
  </span>
)

// DecisionBar decides what a session asks, at the foot of its stage, one
// request at a time: what it is, in a line that shows it in the turns;
// which of how many; the other thing to do; a note to go with it, written
// in the same bar, for an agent that takes one; and the one thing to do,
// once what it asks is read. The chords decide it from anywhere: Cmd or
// Ctrl with Enter does the one thing, with Backspace refuses, and with
// Shift too opens the note. Over the session's screen or its changes, which
// do not show what it asks, the bar only says that it asks, and decides
// nothing, until the person opens it into a panel that shows it whole over
// what they look at. It holds still for a moment as it shows and whenever
// what it decides changes, so that a tap meant for what was there lands on
// nothing. Where the page can no longer answer, it says so in place, and
// opens the screen where the agent's own dialog still asks.
export function DecisionBar({
  c,
  s,
  d,
  r,
  lens = 'turns',
  panel,
  show,
  screen,
}: {
  c: Computer
  s: Session
  d: Decisions
  r: Request
  /** What shows over the bar. */
  lens?: 'turns' | View
  panel: Panel
  /** Shows the request in the turns. */
  show: () => void
  /** Opens the session's screen, where a pane shows it. */
  screen: (() => void) | undefined
}) {
  const bar = useBar(c, d, r)
  const w = words(r)
  const note = d.note
  const phone = !wide.value
  const { expanded } = panel
  const collapsed = lens !== 'turns' && !expanded
  const notes = supportsRefusalNote(s.agent)
  // What the bar holds: the request it decides, or the note that goes with
  // its refusal, in the bar or in the panel. While the bar holds still after
  // that changed, nothing decides: no tap, no key on a focused button, no
  // Enter in the note and no chord.
  const holds = note === null ? r.id : `${r.id}\u0000note`
  const arming = useGuard(`${holds}\u0000${collapsed ? 'collapsed' : expanded ? 'expanded' : 'bar'}`)
  const decides = bar.live && !d.busy && d.answerable && !bar.stranded
  const yes = decides && bar.ready && (r.kind !== 'question' || !!bar.all)
  const allow = () => arming || d.decide(r, 'allow', bar.all ? { answers: bar.all } : {})
  const deny = () => arming || d.decide(r, 'deny', note?.trim() ? { message: note.trim() } : {})
  const write = () => arming || d.setNote('')
  const collapse = () => panel.set(false)
  const hears = decides && !arming && !collapsed
  useChords({
    'mod+Enter': hears && (note !== null ? deny : yes && allow),
    'mod+Backspace': hears && note === null && deny,
    'mod+shift+Backspace': hears && note === null && notes && write,
  })
  useKeys({ Escape: expanded && note === null && collapse })
  // The note takes the keyboard as it opens, and gives it back to what
  // opened it as it closes.
  const field = useRef<HTMLInputElement>(null)
  const other = useRef<HTMLButtonElement>(null)
  const was = useRef(note !== null)
  useLayoutEffect(() => {
    if (note !== null && !was.current) field.current?.focus({ preventScroll: true })
    if (note === null && was.current && document.activeElement === document.body) other.current?.focus()
    was.current = note !== null
  }, [note])
  // The panel takes the keyboard as it opens, so that its arrows scroll
  // what it asks, and gives it back to what opened it as it closes.
  const body = useRef<HTMLDivElement>(null)
  const review = useRef<HTMLButtonElement>(null)
  const open = useRef(false)
  useLayoutEffect(() => {
    if (expanded && !open.current) focusOn(body.current)
    if (!expanded && open.current && nowhere()) focusOn(review.current)
    open.current = expanded
  }, [expanded])

  const count = d.open.length > 1 && (
    <span class="num">
      {d.open.indexOf(r) + 1}/{d.open.length}
    </span>
  )
  const why = bar.stranded
    ? 'tmag can no longer answer this from here. It still asks on its screen: answer it there.'
    : !d.answerable && 'Answer it in its terminal.'

  if (collapsed && (!bar.live || !why))
    return (
      <Island class="decision is-collapsed" label="Decide what it asks">
        <div class="db">
          {bar.live ? (
            <>
              <span class="db-label">
                <Said {...bar.label} />
              </span>
              {count}
              <Button ref={review} kind="primary" aria-expanded={false} onClick={() => panel.set(true)}>
                Review request
              </Button>
            </>
          ) : (
            <Off c={c} />
          )}
        </div>
      </Island>
    )

  const pager = count && (
    <span class="pager">
      {count}
      <IconButton
        icon="chev-l"
        size="xs"
        label="Previous request"
        disabled={d.open[0] === r}
        onClick={() => d.choose(d.open[d.open.indexOf(r) - 1]?.id ?? r.id)}
      />
      <IconButton
        icon="chev-r"
        size="xs"
        label="Next request"
        disabled={d.open.at(-1) === r}
        onClick={() => d.choose(d.open[d.open.indexOf(r) + 1]?.id ?? r.id)}
      />
    </span>
  )
  // What the request is and which of how many, before what decides it; the
  // panel says both over what it asks.
  const lead = expanded ? null : (
    <>
      {bar.live ? (
        <button type="button" class="db-label" title="Show what it asks" onClick={show}>
          <Said {...bar.label} />
        </button>
      ) : (
        <Off c={c} />
      )}
      {pager}
    </>
  )

  let foot: ComponentChildren
  if (why) {
    // Where the page cannot answer, the bar says why, and opens the screen,
    // unless it shows already.
    const said = <span class="db-label db-why">{why}</span>
    const opens = screen && lens !== 'screen' && (
      <Button kind="primary" onClick={screen}>
        Open its screen
      </Button>
    )
    foot = phone ? (
      <>
        <div class="db-r1">{said}</div>
        {opens && <div class="db-r2">{opens}</div>}
      </>
    ) : (
      <div class="db">
        {said}
        {opens}
      </div>
    )
  } else if (note !== null) {
    const input = (
      <input
        ref={field}
        class="field db-field"
        aria-label="Reason"
        placeholder={placeholders(r, agentName(s.agent))}
        value={note}
        disabled={!!d.busy}
        onInput={(e) => d.setNote(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            if (decides) deny()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            d.setNote(null)
          }
        }}
      />
    )
    const cancel = (
      <Button kind={phone ? 'secondary' : 'plain'} disabled={!!d.busy} onClick={() => d.setNote(null)}>
        Cancel
      </Button>
    )
    const confirm = (
      <Button kind="primary" busy={!!d.busy} disabled={!decides} kbd={phone ? undefined : `${mod}⏎`} onClick={deny}>
        {w.no}
      </Button>
    )
    foot = phone ? (
      <>
        <div class="db-r1">{input}</div>
        <div class="db-r2">
          {cancel}
          {confirm}
        </div>
      </>
    ) : (
      <div class="db">
        {!expanded && <Glyph kind="blocked" label={false} />}
        <span class="db-kind db-notekind">{w.no}</span>
        {input}
        {cancel}
        {confirm}
      </div>
    )
  } else {
    // A plan is kept with what should change in it, where the agent takes
    // that; anything else is refused at once, or with a note, beside it and
    // apart from what allows, which takes none.
    const no =
      r.kind === 'plan' && notes ? (
        <Button
          ref={other}
          busy={d.busy === 'deny'}
          disabled={!decides}
          title={phone ? `${w.no} with a note` : `${w.no} with a note (⇧${mod}⌫) · without one: ${mod}⌫`}
          onClick={write}
        >
          {w.no}…
        </Button>
      ) : (
        <span class="db-deny-group">
          <Button
            busy={d.busy === 'deny'}
            disabled={!decides}
            title={phone ? undefined : `${w.no} (${mod}⌫)`}
            onClick={deny}
          >
            {w.no}
          </Button>
          {notes && (
            <Button
              ref={other}
              class="db-note-btn"
              disabled={!decides}
              aria-label={`${w.no} with note`}
              title={`${w.no} with a note (⇧${mod}⌫)`}
              onClick={write}
            >
              Note
            </Button>
          )}
        </span>
      )
    const allows = (
      <Button
        kind="primary"
        busy={d.busy === 'allow'}
        disabled={!yes}
        kbd={phone ? undefined : `${mod}⏎`}
        onClick={allow}
      >
        {w.yes}
      </Button>
    )
    foot = phone ? (
      <>
        {lead && <div class="db-r1">{lead}</div>}
        <div class="db-r2">
          {no}
          {allows}
        </div>
      </>
    ) : (
      <div class="db">
        {lead ?? <span class="sp" />}
        {no}
        {allows}
      </div>
    )
  }

  return (
    <Island
      class={cls('decision', expanded && 'is-expanded', why ? 'is-out' : note !== null && 'is-note')}
      arming={arming && !why}
      label="Decide what it asks"
    >
      {expanded && (
        <>
          <div class="db-head">
            {bar.live ? <Said kind={bar.label.kind} /> : <Off c={c} />}
            {pager}
            <span class="sp" />
            <Button kind="plain" size="sm" aria-label="Open in Turns" onClick={show}>
              <span>
                <span class="db-open">Open in </span>Turns
              </span>
            </Button>
            <IconButton icon="x" label="Collapse request" onClick={collapse} />
          </div>
          {/* Keyed, each request shows from its top. Escape closes the panel
              from a field of what it asks too, which keeps what it holds. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: it hears a key of the fields it holds */}
          <div
            key={r.id}
            class="db-body"
            ref={body}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.isComposing || note !== null) return
              e.preventDefault()
              collapse()
            }}
          >
            <Ask c={c} s={s} r={r} d={d} selected compact />
          </div>
        </>
      )}
      {foot}
    </Island>
  )
}

// Strip is what a session asks, in a line over a phone's keys while its
// screen shows, which the screen lens holds: it opens the panel that decides
// it over the screen, and takes the keyboard back as that closes.
export function Strip({
  c,
  d,
  r,
  expanded,
  onReview,
}: {
  c: Computer
  d: Decisions
  r: Request
  /** Whether the panel it opens shows. */
  expanded: boolean
  onReview: () => void
}) {
  const bar = useBar(c, d, r)
  const way = useRef<HTMLButtonElement>(null)
  const open = useRef(expanded)
  useLayoutEffect(() => {
    if (!expanded && open.current && nowhere()) focusOn(way.current)
    open.current = expanded
  }, [expanded])
  if (!bar.live) return <Off c={c} />
  return (
    <>
      <button type="button" class="db-label" onClick={onReview}>
        <Said {...bar.label} />
      </button>
      {d.open.length > 1 && (
        <span class="num strip-n">
          {d.open.indexOf(r) + 1}/{d.open.length}
        </span>
      )}
      <Button
        ref={way}
        kind="plain"
        size="sm"
        class="strip-go"
        aria-label="Review request"
        aria-expanded={expanded}
        onClick={onReview}
      >
        Review
        <Icon name="chev-u" size="sm" />
      </Button>
    </>
  )
}
