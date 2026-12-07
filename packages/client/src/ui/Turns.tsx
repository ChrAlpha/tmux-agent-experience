import { useSecond } from './kit/clock'
import './Turns.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Computer, lastTurns } from '../computer'
import type { Prompt, Session as S, Turn } from '../contract'
import { explain } from '../explain'
import { hash } from '../route'
import { title } from '../store'
import { cut, paneOf, span, status, step, unwritten } from '../view'
import { Surface } from './axiom'
import { Copy, Down, Next } from './icons'
import { cls } from './kit/cls'
import type { Say } from './kit/Snackbar'
import { Dots, State } from './kit/State'
import { Markdown } from './Markdown'
import { Requests } from './Requests'
import { useFollow } from './Scroller'

// newest is what of the turns the person reads first: the request a link
// named, what the session asks, a prompt on its way, what the turn that
// runs does, else the last turn.
const newest = (t: HTMLElement) =>
  t.querySelector('.card.focus') ??
  t.querySelector('.cards') ??
  t.querySelector('.prompt.sent') ??
  t.querySelector(':scope > .running') ??
  t.querySelector(':scope > .turn:last-of-type')

// Turns are a session's last turns, which say so at their top where there
// may be older ones: what it was given and what it answered, then what the
// session does now, what it asks or what it does in the turn it runs, and
// what the page sent it that they do not show yet.
export function Turns({
  c,
  id,
  s,
  request,
  say,
  screen,
}: {
  c: Computer
  id: string
  s: S | undefined
  /** The request a link named. */
  request?: string
  say: Say
  /** Opens the session's screen. */
  screen: () => void
}) {
  const read = c.turnsOf(id).value
  const sent = c.sentTo(id).value
  const follow = useFollow()
  const timeline = useRef<HTMLDivElement>(null)
  // The newest comes into view as it changes, where the person follows;
  // what the person just sent, or a link just named, whatever they read.
  const was = useRef<{ unit: Element | null; sent: number; request?: string }>({
    unit: null,
    sent: sent.length,
    request,
  })
  useLayoutEffect(() => {
    const t = timeline.current
    if (!t) return
    const unit = newest(t)
    const now = sent.length > was.current.sent || request !== was.current.request
    const moved = unit !== was.current.unit
    was.current = { unit, sent: sent.length, request }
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
  const shown = sent.map((p) => <PromptText key={`sent-${p.id}`} p={{ text: p.text }} sent={s?.state ?? 'idle'} />)
  // What the session does now, what it works on in the turn it runs or
  // what it asks, ends the turns where it stays, whether or not they show
  // its turn yet: a card keeps what is typed in it.
  const live =
    s?.state === 'working' ? (
      <Running key="running" c={c} id={id} s={s} screen={screen} />
    ) : (
      s && <Requests key="asks" c={c} s={s} focus={request} open={screen} />
    )
  if (!c.can('read') || !turns) {
    // A session of a computer that has not answered since the page opened,
    // as one an alert or a reload links to, is not known yet: its turns are
    // read once the computer answers and shows it.
    const unknown = !s && !c.loaded.value && !c.live.value && !!c.problem.value
    return (
      <div class="timeline" ref={timeline}>
        {!c.can('read') ? (
          <State>
            <p class="empty">tmag on this computer does not read a session's turns.</p>
          </State>
        ) : read.error ? (
          <State kind="error">
            <p class="empty error">{explain(read.error)}</p>
          </State>
        ) : unknown ? (
          <State>
            <p class="empty">Its turns show once {title(c)} answers.</p>
          </State>
        ) : (
          <State kind="loading">
            <p class="empty">Reading its turns…</p>
          </State>
        )}
        {live}
        {shown}
      </div>
    )
  }
  // The last turn read is the one that runs, or asks, unless tmag names
  // another, which the transcript does not show yet: what it does now
  // follows it in place of its reply.
  const last = turns[turns.length - 1]
  const active = !!s && (s.state === 'working' || s.state === 'blocked')
  const endsLast = active && !!last && (!s.turn || s.turn === last.id)
  // Why they were not read again, where the page's strip does not say it,
  // as it does of a computer that does not answer.
  const unread = c.live.value && read.error
  return (
    <div class="timeline" ref={timeline}>
      {turns.length >= lastTurns && <p class="older">Its last {lastTurns} turns</p>}
      {turns.map((turn, i) => {
        const ends = endsLast && turn === last
        return (
          <article class="turn" key={turn.id || i}>
            {turn.prompts.map((p, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a turn's prompts only grow at its end
              <PromptText key={j} p={p} />
            ))}
            {turn.reply ? (
              <Reply c={c} id={id} turn={turn} last={turn === last} say={say} />
            ) : (
              !ends && <p class="muted no-reply">{c.stopped(id, turn.id) ? 'Stopped' : 'No reply'}</p>
            )}
          </article>
        )
      })}
      {!turns.length && !active && !sent.length && (
        <State>
          <p class="empty">No turns yet.</p>
        </State>
      )}
      {live}
      {shown}
      {unread && <p class="muted error">{explain(unread)}</p>}
    </div>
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

// Running is what a session does in the turn it works on, in a line: what
// it says it works on, as its pane's title, read with its screen, says, for
// how long, and the tool it runs; where a pane shows it, the line opens its
// screen. Where tmag has heard nothing from it for long, with no tool
// running, it says so, as the guess it is.
function Running({ c, id, s, screen }: { c: Computer; id: string; s: S; screen: () => void }) {
  const at = useSecond(true)
  const pane = c.can('read') && !!paneOf(c.view.value, s)
  const said = pane ? c.screenOf(id).value.value?.title : undefined
  const doing = step(c.view.value, s, c.pulse.value.value, c.live.value, at)
  const line = (
    <>
      <span class="word working">{said || status(s)}</span>
      <span class="running-time"> · {elapsed(s.since, at)}</span>
      {doing && doing.kind !== 'quiet' && <span class="running-step"> · {doing.text}</span>}
    </>
  )
  return (
    <div class="running">
      <Dots />
      {pane ? (
        <a
          class="running-line"
          href={hash({ name: 'session', at: c.name, id, view: 'screen' })}
          onClick={(e) => {
            e.preventDefault()
            screen()
          }}
        >
          <span class="running-text">{line}</span>
          <Next />
        </a>
      ) : (
        <p class="running-line">
          <span class="running-text">{line}</span>
        </p>
      )}
      {doing?.kind === 'quiet' && (
        <p class="running-quiet">
          tmag has heard nothing from it for {span(doing.ms, true)} and no tool runs. It may be thinking, or asking
          something on its screen that tmag cannot see.
        </p>
      )}
    </div>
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
function Reply({ c, id, turn, last, say }: { c: Computer; id: string; turn: Turn; last: boolean; say: Say }) {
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
      <div class="reply">
        <Markdown src={text} say={say} />
      </div>
      {(more || copied) && (
        <div class="reply-foot">
          {more && (
            <button
              class="btn compact neutral all"
              type="button"
              aria-label="Show all of the reply"
              aria-busy={reading}
              onClick={show}
            >
              <Down />
              {reading ? 'Reading…' : 'Show all'}
            </button>
          )}
          {copied && (
            <button class="btn compact neutral copy" type="button" aria-label="Copy the reply" onClick={copy}>
              <Copy />
              Copy
            </button>
          )}
        </div>
      )}
    </>
  )
}

// PromptText is a prompt of a turn, or one the page sent that no turn shows
// yet, as a message with a tail: the person's from the right, another's,
// an agent's or a task's, from the left, named.
function PromptText({ p, sent }: { p: Prompt; sent?: S['state'] }) {
  const [open, setOpen] = useState(false)
  const long = p.text.length > 600 || p.text.split('\n').length > 12
  const who = sent ? 'sent' : p.from === 'peer' ? 'from an agent' : p.from === 'task' ? 'background task' : p.from
  return (
    <Surface class={cls('prompt', p.from && 'from', sent && 'sent', long && !open && 'folded')} layers="fill">
      <div class="text">
        {who && <span class="who">{who}</span>}
        {p.text || '(no text)'}
      </div>
      {sent && (
        <span class="sent-note">
          {sent === 'idle' ? 'It starts a turn with this' : 'It reads this at its next step'}
        </span>
      )}
      {long && (
        <button class="more" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
          <Down />
        </button>
      )}
    </Surface>
  )
}
