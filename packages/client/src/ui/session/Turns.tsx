import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Computer, lastTurns } from '../../computer'
import type { Prompt, Session, Turn } from '../../contract'
import { explain, outcome } from '../../explain'
import { snippet, unprompted } from '../../places'
import { hash } from '../../route'
import { called, title } from '../../store'
import { cut, failure, find, paneOf, run, span, status, step, stoppable, unwritten } from '../../view'
import { wide } from '../frame'
import { Button, IconButton } from '../kit/Button'
import { useSecond } from '../kit/clock'
import { cls } from '../kit/cls'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { say } from '../kit/say'
import { Tag } from '../kit/Tag'
import { worksOn } from '../naming'
import { Ask } from './Ask'
import type { Decisions, Trace } from './Decision'
import { Markdown } from './Markdown'
import { sender } from './sender'

// newest is what of the turns the person reads first: what the bar
// decides, what else the session asks, a prompt on its way, what the turn
// that runs does, else the last turn.
const newest = (doc: HTMLElement) =>
  doc.querySelector('.ask.is-sel') ??
  doc.querySelector('.asks') ??
  doc.querySelector('.p.is-sent') ??
  doc.querySelector('.progress') ??
  [...doc.querySelectorAll(':scope > section.turn')].at(-1) ??
  null

/**
 * follow brings the newest of what the turns show into view as the person
 * reads them: all of it, at the end, where it fits the room above the
 * island, else from its top; with no unit, the end. It moves only while
 * the person follows: they have not touched what scrolls since it last
 * moved, or they are at its end; `now` moves it whatever they did, as after
 * they sent something.
 */
type Follow = (unit?: Element | null, now?: boolean) => void

// useFollow keeps what scrolls on the newest of what it shows. Nothing the
// page lays out depends on where it is scrolled to, so that scrolling
// never moves what it scrolls under. What it last brought into view stays
// there, as what it shows grows or its room changes, until the person
// touches it; at its end it stays at its end as its room changes, as a
// keyboard opens.
function useFollow(ref: { current: HTMLElement | null }) {
  const unit = useRef<Element | null>(null)
  const kept = useRef(true)
  const atEnd = useRef(true)
  const [away, setAway] = useState(false)
  const read = () => {
    const el = ref.current
    if (!el) return
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
    setAway(!atEnd.current)
  }
  // place shows a unit as follow does, or the end where it is gone.
  const place = (u: Element | null) => {
    const el = ref.current
    if (!el) return
    const pad = getComputedStyle(el)
    const over = Number.parseFloat(pad.paddingTop)
    const under = Number.parseFloat(pad.paddingBottom)
    const shown = u?.isConnected ? u : null
    const top = shown ? shown.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0
    const fits = !shown || el.scrollHeight - under - top <= el.clientHeight - over - under
    el.scrollTop = fits ? el.scrollHeight : top - over
    read()
  }
  const follow: Follow = (u = null, now = false) => {
    if (!now && !kept.current && !atEnd.current) return
    unit.current = u
    kept.current = true
    place(u)
  }
  const latest = useRef({ place, read })
  latest.current = { place, read }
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
    // The person's own touch lets go of what the page kept in view.
    const touched = () => {
      kept.current = false
    }
    const touches = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const t of touches) el.addEventListener(t, touched, { passive: true })
    return () => {
      replaced.disconnect()
      resized.disconnect()
      for (const t of touches) el.removeEventListener(t, touched)
    }
  }, [])
  return { follow, away, read }
}

// Turns are a session's last turns as a document, which says so at its top
// where there may be older ones: what each was given and what it
// answered, the latest whole and those before it a line each until the
// person opens one; then what the session does now, in the turn it runs:
// what it asks, or what it works on; what the person decided from here;
// and what the page sent it that the turns do not show yet. It opens at
// the start of its last turn where that is longer than the room, else at
// its end, and follows what is newest while the person does.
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
  const sent = c.sentTo(id).value
  const pane = useRef<HTMLDivElement>(null)
  const doc = useRef<HTMLDivElement>(null)
  const { follow, away, read: scrolled } = useFollow(pane)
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
  const turns = read.value
  // What the transcript holds may lag what tmag reported, and no event
  // follows: the reply of a turn an idle session ended, which Claude Code
  // may write after its Stop hook, or a prompt sent that no turn shows yet.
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
  // any after it; and those the person opened since.
  const from = useRef<string | null>(null)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())

  const pending = [
    ...sent.map((p) => <Said key={`sent-${p.id}`} c={c} s={s} p={{ text: p.text }} sent={s?.state ?? 'idle'} />),
    ...(flying ? [<Said key="flying" c={c} s={s} p={{ text: flying }} sent="sending" />] : []),
  ]
  // What the session does now, what it works on in the turn it runs or
  // what it asks, ends the turns, whether or not they show its turn yet.
  const live =
    s?.state === 'working' ? (
      <Progress key="progress" c={c} id={id} s={s} screen={screen} />
    ) : s && (d.open.length > 0 || d.gone) ? (
      <div key="asks" class="asks">
        {d.gone && <p class="doc-note">The request this link names is no longer open.</p>}
        {d.open.map((r) => (
          <Ask key={r.id} c={c} s={s} r={r} d={d} selected={r === d.target} />
        ))}
      </div>
    ) : null

  // The live tail is one section, the last, whether or not the turns read
  // show the turn it ends yet, so what it holds stays as the transcript
  // catches up: a Stop on its way, the keyboard's focus.
  let body: ComponentChildren
  let runs: Turn | undefined
  let loose = d.traces
  let unread: Error | undefined
  if (!c.can('read') || !turns) {
    // A session of a computer that has not answered since the page opened,
    // as one an alert or a reload links to, is not known yet: its turns are
    // read once the computer answers and shows it.
    const unknown = !s && !c.loaded.value && !c.live.value && !!c.problem.value
    body = (
      <p class={cls('doc-note', !!read.error && 'is-error')}>
        {!c.can('read')
          ? "tmag on this computer does not read a session's turns."
          : read.error
            ? explain(read.error)
            : unknown
              ? `Its turns show once ${title(c)} answers.`
              : 'Reading its turns…'}
      </p>
    )
  } else {
    // The last turn read is the one that runs, or asks, unless tmag names
    // another, which the transcript does not show yet: what it does now
    // follows it in place of its reply.
    const last = turns[turns.length - 1]
    const active = !!s && (s.state === 'working' || s.state === 'blocked')
    const endsLast = active && !!last && (!s.turn || s.turn === last.id)
    if (endsLast) runs = last
    if (from.current === null && turns.length)
      from.current = turns[endsLast ? turns.length - 2 : turns.length - 1]?.id ?? ''
    const first = from.current ? turns.findIndex((t) => t.id === from.current) : -1
    const shownTurns = new Set(turns.map((t) => t.id))
    loose = d.traces.filter((t) => !t.turn || !shownTurns.has(t.turn))
    // Why they were not read again, where the page's own line does not
    // say it, as it does of a computer that does not answer.
    if (c.live.value) unread = read.error
    body = (
      <>
        {turns.length >= lastTurns && <p class="older">Its last {lastTurns} turns</p>}
        {turns.map((turn, i) => {
          if (turn === runs) return null
          if (first >= 0 && i < first && !opened.has(turn.id))
            return (
              <Line key={turn.id || i} c={c} s={s} turn={turn} open={() => setOpened(new Set(opened).add(turn.id))} />
            )
          return (
            <section class="turn" key={turn.id || i}>
              <div class="band">
                <Prompts c={c} s={s} prompts={turn.prompts} />
              </div>
              <Traces traces={d.traces.filter((t) => t.turn === turn.id)} />
              <Ended c={c} id={id} s={s} turn={turn} last={turn === last} />
            </section>
          )
        })}
        {!turns.length && !active && !pending.length && <p class="doc-note">No turns yet.</p>}
      </>
    )
  }
  return (
    <>
      <div class={cls(wide.value ? 'lens-pane' : 'p-body', 'turns')} ref={pane} onScroll={scrolled}>
        <div class="doc" ref={doc}>
          {body}
          <Tail
            c={c}
            s={s}
            prompts={runs?.prompts ?? []}
            traces={runs ? [...d.traces.filter((t) => t.turn === runs.id), ...loose] : loose}
            pending={pending}
            live={live}
          />
          {unread && <p class="doc-note is-error">{explain(unread)}</p>}
        </div>
      </div>
      {away && <IconButton class="to-end glass" icon="down" label="Go to the end" onClick={() => follow(null, true)} />}
    </>
  )
}

// Tail is what follows the turns that ended: the prompts of the turn that
// runs, where the turns read show it, and what the person sent that starts
// or joins it; what they decided; and what the session does now.
function Tail({
  c,
  s,
  prompts,
  traces,
  pending,
  live,
}: {
  c: Computer
  s: Session | undefined
  prompts: readonly Prompt[]
  traces: readonly Trace[]
  pending: ComponentChildren[]
  live: ComponentChildren
}) {
  if (!prompts.length && !traces.length && !pending.length && !live) return null
  return (
    <section class="turn">
      {(prompts.length > 0 || pending.length > 0) && (
        <div class="band">
          <Prompts c={c} s={s} prompts={prompts} />
          {pending}
        </div>
      )}
      <Traces traces={traces} />
      {live}
    </section>
  )
}

// Prompts are what a turn was given, in the order it was given them.
function Prompts({ c, s, prompts }: { c: Computer; s: Session | undefined; prompts: readonly Prompt[] }) {
  return (
    <>
      {prompts.map((p, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a turn's prompts only grow at its end
        <Said key={j} c={c} s={s} p={p} mid={j > 0} />
      ))}
    </>
  )
}

// Traces are what the person decided from this page in a turn, a quiet line
// each: what it was, how they decided, and the note that went with it.
function Traces({ traces }: { traces: readonly Trace[] }) {
  return (
    <>
      {traces.map((t) => (
        <p key={t.request} class="decided">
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
      ))}
    </>
  )
}

// Who is what an eyebrow over a prompt says of who wrote it: the person,
// the agent that sent it, by what the page calls its session, or a
// background task of the session's own.
function Who({ c, s, p }: { c: Computer; s: Session | undefined; p: Prompt }) {
  if (!p.from) return <>You</>
  if (p.from === 'task')
    return (
      <>
        <Icon name="clock" size="xs" />
        Task
      </>
    )
  if (p.from !== 'peer') return <>{p.from}</>
  const by = sender(p.text)
  if (!by) return <>An agent</>
  const other = by.session ? find(c.view.value, by.session) : undefined
  return other ? (
    <>
      {called(c, other, s)}
      <span class="dot">·</span>
      <Tag agent={by.agent} />
    </>
  ) : (
    <Tag agent={by.agent} />
  )
}

// Said is a prompt of a turn, or one the page sent that no turn shows yet,
// dashed until one does: under an eyebrow that says who wrote it, and
// whether it came in the middle of the turn, as the person wrote it. A long
// one folds until the person opens it.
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
  /** How a prompt the page sent fares: on its way, or sent to a session in this state. */
  sent?: Session['state'] | 'sending'
}) {
  const [open, setOpen] = useState(false)
  const text = p.from === 'peer' ? unprompted(p.text) : p.text
  const long = text.length > 600 || text.split('\n').length > 12
  const reply = p.from === 'peer' && sender(p.text)?.reply
  const sub = sent === 'sending' ? 'sending…' : sent ? 'sent' : reply ? 'reply' : mid ? 'mid-turn' : ''
  return (
    <div class={cls('p', p.from && 'is-from', sent && 'p-opt is-sent', long && !open && 'is-folded')}>
      <p class="p-tag">
        <Who c={c} s={s} p={p} />
        {sub && <span class="p-sub">· {sub}</span>}
      </p>
      <div class="p-text">{text || '(no text)'}</div>
      {sent && sent !== 'sending' && (
        <p class="p-note">{sent === 'idle' ? 'It starts a turn with this' : 'It reads this at its next step'}</p>
      )}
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
// and the first words of what it answered, which opens it whole.
function Line({ c, s, turn, open }: { c: Computer; s: Session | undefined; turn: Turn; open: () => void }) {
  const p = turn.prompts[0]
  const asked = p ? (p.from === 'peer' ? unprompted(p.text) : p.text).split('\n').find((l) => l.trim()) : ''
  return (
    <button type="button" class="turn turn-c" aria-expanded="false" onClick={open}>
      <span class="tc-1">
        <Icon name="chev-r" size="sm" class="i-dim" />
        {p && (
          <span class="tc-tag">
            <Who c={c} s={s} p={p} />
          </span>
        )}
        <span class="tc-p">{asked || '(no text)'}</span>
      </span>
      <span class="tc-2">{lead(turn.reply) || (c.stopped(s?.id ?? '', turn.id) ? 'Stopped' : 'No reply')}</span>
    </button>
  )
}

// Ended is how a turn ended: what the agent answered, or that it answered
// nothing, as when the person stopped it; and why it failed, where it did.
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
    </>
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
  const copy = () => {
    const read = short ? whole(c, id, turn, last).catch(() => undefined) : Promise.resolve(text)
    const copied = read.then((t) => t ?? text)
    const written =
      short && typeof ClipboardItem === 'function' && typeof navigator.clipboard.write === 'function'
        ? navigator.clipboard.write([
            new ClipboardItem({ 'text/plain': copied.then((t) => new Blob([t], { type: 'text/plain' })) }),
          ])
        : copied.then((t) => navigator.clipboard.writeText(t))
    written.then(
      () => read.then((t) => say(t === undefined ? 'Copied its first 16 KiB: tmag cut the rest.' : 'Copied')),
      () => say('The browser did not let the page copy it.', true),
    )
  }
  // Copy follows the last reply, and a long one, where it is worth a line.
  const long = text.length > 280 || text.split('\n').length > 3
  const copied = copies && (last || long)
  return (
    <>
      <Markdown class="reply" src={text} />
      {(more || copied) && (
        <div class="reply-foot">
          {more && (
            <Button kind="plain" size="sm" icon="down" busy={reading} aria-label="Show all of the reply" onClick={show}>
              {reading ? 'Reading…' : 'Show all'}
            </Button>
          )}
          {copied && (
            <Button kind="plain" size="sm" icon="copy" aria-label="Copy the reply" onClick={copy}>
              Copy
            </Button>
          )}
        </div>
      )}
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

// Progress is what a session does in the turn it works on, in a row: what
// it says it works on, as its pane's title says, the call it runs, and for
// how long; where a pane shows it, the row opens its screen; and the way to
// stop the turn. Where tmag has heard nothing from it for long, with no
// tool running, it says so, as the guess it is.
function Progress({ c, id, s, screen }: { c: Computer; id: string; s: Session; screen: (() => void) | undefined }) {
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
    <div class={cls('progress', quiet && 'is-quiet')}>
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
