import { signal } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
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
  unanswerable,
  unanswered,
  words,
} from '../../requests'
import { hash } from '../../route'
import { go, nextAfter, reviewing, route, title } from '../../store'
import { agentName, asOf, can } from '../../view'
import { wide } from '../frame'
import { mod, useChords } from '../keys'
import { Button, IconButton } from '../kit/Button'
import { cls } from '../kit/cls'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { Island, useGuard } from '../kit/Island'
import { say } from '../kit/say'
import { onward } from './review'

/** A decision the person made from this page, which the turn it was made in keeps as a line. */
export interface Trace {
  request: string
  /** The turn the session ran as the person decided. */
  turn: string | undefined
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
  /** Whether an answer is on its way. */
  busy: boolean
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
  // A request is read again whenever the watch reports its session.
  useEffect(() => {
    if (!s || !c.can('request')) return
    for (const r of s.state === 'blocked' ? s.requests : []) if (!c.decided.value.has(r.id)) c.loadRequest(s.id, r.id)
  }, [c, s])
  const [busy, setBusy] = useState(false)

  async function decide(
    r: Request,
    decision: 'allow' | 'deny',
    extra: { message?: string; answers?: Record<string, string> } = {},
  ) {
    if (busy || !s) return
    setBusy(true)
    try {
      await c.act({ verb: 'answer', target: s.id, request: r.id, decision, ...extra })
    } catch (e) {
      setBusy(false)
      say(outcome(e, 'answer', s), true)
      return
    }
    setBusy(false)
    keep(key, ({ given: { [r.id]: _, ...rest } }) => ({ given: rest, noted: null }))
    const input = c.requestOf(r.id).value.value?.input
    const l = label(r, input)
    const done = answered(r, decision, extra.answers)
    const trace: Trace = {
      request: r.id,
      turn: s.turn,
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
    answerable: !!s && can(s, 'answer') && c.can('answer'),
  }
}

// What the person writes with a refusal, as each kind of request asks it.
const placeholders = (r: Request, agent: string) =>
  r.kind === 'question'
    ? `Tell ${agent} why you are declining (optional)`
    : r.kind === 'plan'
      ? 'What should change in the plan? (optional)'
      : `Tell ${agent} why (optional)`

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
  return { label: label(r, input, done), all, qs, stranded, live: c.live.value }
}

// What a request is, in a line: its kind and what of it the bar shows.
function Said({ kind, detail, code }: { kind: string; detail: string; code: boolean }) {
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
      {title(c)} is not answering · {asOf(c.heard.value)}
    </span>
  </span>
)

// DecisionBar decides what a session asks, at the foot of its stage, one
// request at a time: what it is, in a line that shows it in the turns;
// which of how many; the other thing to do, which may go with a note
// written in the same bar; and the one thing to do. The chords decide it
// from anywhere: Cmd or Ctrl with Enter does the one thing, with Backspace
// refuses, and with Shift too opens the note. It holds still for a moment
// as it shows and whenever what it decides changes, so that a tap meant
// for what was there lands on nothing. Where the page can no longer
// answer, it says so in place, and opens the screen where the agent's own
// dialog still asks.
export function DecisionBar({
  c,
  s,
  d,
  r,
  show,
  screen,
}: {
  c: Computer
  s: Session
  d: Decisions
  r: Request
  /** Shows the request in the turns. */
  show: () => void
  /** Opens the session's screen, where a pane shows it. */
  screen: (() => void) | undefined
}) {
  const bar = useBar(c, d, r)
  const w = words(r)
  const note = d.note
  const phone = !wide.value
  // What the bar holds: the request it decides, or the note that goes with
  // its refusal. While the bar holds still after that changed, nothing
  // decides: no tap, no key on a focused button, no Enter in the note and
  // no chord.
  const kind = note === null ? r.id : `${r.id}\u0000note`
  const arming = useGuard(kind)
  const decides = bar.live && !d.busy && d.answerable && !bar.stranded
  const yes = decides && (r.kind !== 'question' || !!bar.all)
  const allow = () => arming || d.decide(r, 'allow', bar.all ? { answers: bar.all } : {})
  const deny = () => arming || d.decide(r, 'deny', note?.trim() ? { message: note.trim() } : {})
  const write = () => arming || d.setNote('')
  useChords({
    'mod+Enter': decides && !arming && (note !== null ? deny : yes && allow),
    'mod+Backspace': decides && !arming && note === null && deny,
    'mod+shift+Backspace': decides && !arming && note === null && write,
  })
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

  const head = !bar.live ? (
    <Off c={c} />
  ) : (
    <button type="button" class="db-label" title="Show what it asks" onClick={show}>
      <Said {...bar.label} />
    </button>
  )
  const pager = d.open.length > 1 && (
    <span class="pager">
      <span class="num">
        {d.open.indexOf(r) + 1}/{d.open.length}
      </span>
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

  // Where the page cannot answer, the bar says why, and opens the screen.
  if (bar.stranded || !d.answerable) {
    const why = bar.stranded
      ? 'tmag can no longer answer this from here. It still asks on its screen: answer it there.'
      : 'Answer it in its terminal.'
    const opens = screen && (
      <Button kind="primary" onClick={screen}>
        Open its screen
      </Button>
    )
    return (
      <Island class="decision is-out" kind={`${r.id}\u0000out`} label="Decide what it asks">
        {phone ? (
          <>
            <div class="db-r1">
              <span class="db-label db-why">{why}</span>
            </div>
            <div class="db-r2">{opens}</div>
          </>
        ) : (
          <div class="db">
            <span class="db-label db-why">{why}</span>
            {opens}
          </div>
        )}
      </Island>
    )
  }

  if (note !== null) {
    const input = (
      <input
        ref={field}
        class="field field-pill db-field"
        aria-label="Reason"
        placeholder={placeholders(r, agentName(s.agent))}
        value={note}
        disabled={d.busy}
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
      <Button kind={phone ? 'secondary' : 'plain'} disabled={d.busy} onClick={() => d.setNote(null)}>
        Cancel
      </Button>
    )
    const confirm = (
      <Button kind="primary" busy={d.busy} disabled={!decides} kbd={phone ? undefined : `${mod}⏎`} onClick={deny}>
        {w.no}
      </Button>
    )
    return (
      <Island class="decision is-note" kind={kind} arming={arming} label="Decide what it asks">
        {phone ? (
          <>
            <div class="db-r1">{input}</div>
            <div class="db-r2">
              {cancel}
              {confirm}
            </div>
          </>
        ) : (
          <div class="db">
            <Glyph kind="blocked" label={false} />
            <span class="db-kind db-notekind">{w.no}</span>
            {input}
            {cancel}
            {confirm}
          </div>
        )}
      </Island>
    )
  }

  const no = (
    <Button
      ref={other}
      disabled={!decides}
      title={phone ? `${w.no} with a note` : `${w.no} with a note (⇧${mod}⌫) · without one: ${mod}⌫`}
      onClick={write}
    >
      {w.no}…
    </Button>
  )
  const yesButton = (
    <Button kind="primary" busy={d.busy} disabled={!yes} kbd={phone ? undefined : `${mod}⏎`} onClick={allow}>
      {w.yes}
    </Button>
  )
  return (
    <Island class="decision" kind={kind} arming={arming} label="Decide what it asks">
      {phone ? (
        <>
          <div class="db-r1">
            {head}
            {pager}
          </div>
          <div class="db-r2">
            {no}
            {yesButton}
          </div>
        </>
      ) : (
        <div class="db">
          {head}
          {pager}
          {no}
          {yesButton}
        </div>
      )}
    </Island>
  )
}

// Strip is what a session asks, in a line over a phone's keys while its
// screen shows, which the screen lens holds: it opens the turns, where the
// bar decides it.
export function Strip({ c, d, r, decide }: { c: Computer; d: Decisions; r: Request; decide: () => void }) {
  const bar = useBar(c, d, r)
  if (!bar.live) return <Off c={c} />
  return (
    <>
      <button type="button" class="db-label" onClick={decide}>
        <Said {...bar.label} />
      </button>
      {d.open.length > 1 && (
        <span class="num strip-n">
          {d.open.indexOf(r) + 1}/{d.open.length}
        </span>
      )}
      <Button kind="plain" size="sm" class="strip-go" onClick={decide}>
        Decide
        <Icon name="chev-r" size="sm" />
      </Button>
    </>
  )
}
