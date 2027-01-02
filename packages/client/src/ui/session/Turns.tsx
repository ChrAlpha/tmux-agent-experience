import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Computer, lastTurns } from '../../computer'
import type { Prompt, Session, Turn } from '../../contract'
import { explain } from '../../explain'
import { snippet, unprompted } from '../../places'
import { title, whereIs } from '../../store'
import { cursor, lasted, running, shown as shownOf, took, updateCount } from '../../turns'
import { cut, failure, find, promptNames, unwritten } from '../../view'
import { isRead } from '../changes/Changes'
import { totals } from '../changes/files'
import { wide } from '../frame'
import { Button, IconButton } from '../kit/Button'
import { cls } from '../kit/cls'
import { CopyLabel, showCopied } from '../kit/copy'
import { Fold } from '../kit/Fold'
import { Glyph } from '../kit/Glyph'
import { Icon } from '../kit/Icon'
import { say } from '../kit/say'
import { Tag } from '../kit/Tag'
import { Called } from '../naming'
import { Ask } from './Ask'
import type { Flying } from './Composer'
import type { Decisions, Trace } from './Decision'
import { type Reader, useFollow } from './follow'
import { Markdown } from './Markdown'
import { byAgent, sender } from './sender'
import { Cursor, useShows, Way } from './Way'

// newest is what of the turns the person reads first: what the bar
// decides, what else the session asks, a prompt on its way, the end of what
// a working session writes, that the last turn ended without a reply, else
// the last turn.
const newest = (doc: HTMLElement) =>
  doc.querySelector('.ask.is-sel') ??
  doc.querySelector('.asks') ??
  doc.querySelector('.p.is-sent') ??
  doc.querySelector('.cursor') ??
  doc.querySelector(':scope > section.turn:last-of-type:not(:has(> .reply)) > .marker') ??
  [...doc.querySelectorAll(':scope > section.turn')].at(-1) ??
  null

// Turns are a session's turns as a document: its last turns, and those
// before them the person asked for, a page at a time, from its top, which
// says where there are more: what each was given and what it answered,
// the latest whole and those before it a line each until the person opens
// one; then the turn it runs, as far as it is written: what its agent wrote
// on its way, with what it was given and what the person decided from here
// meanwhile, and what the page sent it that the turns do not show yet, each
// where it came; and at its end that it works, or what it asks. It opens at
// the start of its last turn where that is longer than the room, else at its
// end, and follows what is newest while the person does. What comes in as
// the person reads is simply there, as what showed with the page is.
export function Turns({
  c,
  id,
  s,
  d,
  request,
  shown,
  flying,
  screen,
  toChanges,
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
  flying: Flying | null
  /** Opens the session's screen, where a pane shows it. */
  screen: (() => void) | undefined
  /** Opens what its directory changed, where the session shows it. */
  toChanges: (() => void) | undefined
}) {
  const read = c.turnsOf(id).value
  const earlier = c.earlierOf(id).value
  const sent = c.sentTo(id).value
  const pane = useRef<HTMLDivElement>(null)
  const doc = useRef<HTMLDivElement>(null)
  const { follow, reader, away, read: scrolled } = useFollow(pane)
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
  // The newest comes into view as it changes, where the person follows;
  // what the person just sent, or what they asked to see, whatever they read.
  const was = useRef<{
    unit: Element | null
    wrote: number
    sent: number
    flying: boolean
    request?: string
    shown: number
  }>({
    unit: null,
    wrote: 0,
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
    const wrote = working && runs ? runs.prompts.length + updateCount(runs) : 0
    const moved = unit !== w.unit || wrote > w.wrote
    was.current = { unit, wrote, sent: sent.length, flying: !!flying, request, shown }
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
    paging.current = { head, put: reader.hold(doc.current?.querySelector(':scope > .turn')) }
    setReading(true)
    c.loadEarlier(id)
      .catch((e) => say(explain(e), true))
      .finally(() => setReading(false))
  }

  const pending: Pending[] = [
    ...sent.map((p): Pending => ({ id: p.id, text: p.text, sent: p.ended === false ? 'runs' : 'ended' })),
    ...(flying ? [{ ...flying, sent: 'sending' } as const] : []),
  ]
  // The last turn read is the one that runs, or asks, unless tmag names
  // another, which the transcript does not show yet: what it does now
  // follows it in place of its reply.
  const last = all?.[all.length - 1]
  const runs = all ? running(s, last) : undefined
  // What the session asks, while it does.
  const asking = !!s && s.state !== 'working' && (d.open.length > 0 || d.gone)
  // That the session works, or what it asks, ends the turns, whether or not
  // they show its turn yet.
  const working = s?.state === 'working'
  const end = [
    working && <Cursor key="cursor" c={c} s={s} screen={screen} />,
    s && asking && <Asks key="asks" c={c} s={s} d={d} />,
  ].filter((part) => !!part)

  // What follows the turns read, where they do not show the turn it is, is
  // a section of its own, their tail, until they do; that turn keeps it,
  // so that what showed in it stays where it showed, as it was: the first
  // turn after the last read, or, as the turns are first read, the turn
  // that runs.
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
  if (!turns || !all) {
    // A session of a computer that has not answered since the page opened,
    // as one an alert or a reload links to, is not known yet: its turns are
    // read once the computer answers and shows it.
    const unknown = !s && !c.loaded.value && !c.live.value && !!c.problem.value
    parts.push(
      <p key="note" class={cls('doc-note', !!read.error && 'is-error')}>
        {read.error ? explain(read.error) : unknown ? `Its turns show once ${title(c)} answers.` : 'Reading its turns…'}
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
    // are some; where tmag does not say whether there are, as of a declared
    // agent, whose inbox gives its last turns, that they may not be all.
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
            turn={turn}
            pending={pending}
            traces={[...traces, ...loose]}
            end={end}
            reader={reader}
          />
        ) : (
          <Section
            key={keyOf(turn, i)}
            c={c}
            id={id}
            s={s}
            turn={turn}
            traces={traces}
            last={turn === last}
            toChanges={toChanges}
            reader={reader}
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
      <Section key={`tail-${tail.n}`} c={c} id={id} s={s} pending={pending} traces={loose} end={end} reader={reader} />,
    )
  if (unread)
    parts.push(
      <p key="unread" class="doc-note is-error">
        {explain(unread)}
      </p>,
    )
  useLayoutEffect(() => {
    tail.alone = alone
    if (!all) return
    tail.read = true
    tail.last = all.at(-1)?.id
  })
  return (
    <>
      <div class={cls(wide.value ? 'lens-pane' : 'p-body', 'turns')} ref={pane} onScroll={scrolled}>
        <div class="doc" ref={doc}>
          {parts}
        </div>
      </div>
      <div class={cls('to-end', away && 'is-away')} inert={!away || undefined}>
        <IconButton class="to-end-btn" icon="down" label="Go to the end" onClick={() => follow(null, true)} />
      </div>
    </>
  )
}

// Section is a turn in the turns: what it was given, what its agent wrote on
// its way, what the person decided in it, and how it ended, or, while it
// runs, whether it works or what it asks. One before the last that ended is a line until the
// person opens it, which opens into the turn. With no turn, it is what
// follows the turns read.
function Section({
  c,
  id,
  s,
  turn,
  pending = [],
  traces,
  end,
  last = false,
  toChanges,
  reader,
  folded,
  open,
}: {
  c: Computer
  id: string
  s: Session | undefined
  turn?: Turn
  pending?: readonly Pending[]
  traces: readonly Trace[]
  /** What ends the turns, in the turn that runs or after those read: that the session works, or what it asks. */
  end?: ComponentChildren[]
  last?: boolean
  toChanges?: () => void
  reader: Reader
  /** Whether it shows as a line, where it is one before the last that ended. */
  folded?: boolean
  open?: () => void
}) {
  // What the page sent takes the place, and the element, of the prompt the
  // turn shows once it does, so that it stays where it is as it goes, is
  // sent and shows in its turn.
  const ours = c.oursOf(id)
  const names = turn ? promptNames(turn) : []
  const prompts = [
    ...(turn?.prompts ?? []).map((p, j) => {
      const name = names[j] as string
      const mine = ours.get(name)
      // Claude Code takes what the person sends while it works from its
      // inbox, where its transcript tells them from no other peer.
      return mine === undefined
        ? { p, sent: undefined, key: `prompt-${name}` }
        : { p: { ...p, from: undefined }, sent: undefined, key: `sent-${mine}` }
    }),
    ...pending.map(({ id: n, text, sent }) => ({ p: { text } as Prompt, sent, key: `sent-${n}` })),
  ].map(({ p, sent, key }, j) => ({
    key,
    at: p.at,
    // Where the transcript says no time, it stands with what began the turn.
    midway: j > 0 && (!!p.at || !!sent),
    node: <Said key={key} c={c} s={s} p={p} mid={j > 0} sent={sent} />,
  }))
  const decided = traces.map((t) => ({ key: t.request, at: t.at, node: <Decided key={t.request} t={t} /> }))
  const live = !!end && !!turn
  const section = useRef<HTMLElement>(null)
  const shows = useShows(turn, live, section, reader)
  // What shows by itself has what came into the turn where it came; else
  // that stands over how long its agent worked, and never folds with it.
  const inOrder = !!turn && shows.itself && shows.open
  const whole = [
    <div key="band" class="band">
      {(inOrder ? prompts.filter((p) => !p.midway) : prompts).map((p) => p.node)}
    </div>,
    ...(inOrder ? [] : decided.map((d) => d.node)),
    turn && (
      <Way
        key="way"
        c={c}
        id={id}
        turn={turn}
        live={live}
        shows={shows}
        asides={inOrder ? [...prompts.filter((p) => p.midway), ...decided] : []}
        hold={reader.hold}
      />
    ),
    end ?? (turn && <Ended key="ended" c={c} id={id} s={s} turn={turn} last={last} toChanges={toChanges} />),
  ]
  return (
    <section ref={section} class={cls('turn', folded && 'is-folded')}>
      {folded === undefined || !turn || !open ? (
        whole
      ) : (
        <>
          <Fold open={folded}>
            <Line c={c} s={s} turn={turn} open={open} />
          </Fold>
          <Fold open={!folded}>{whole}</Fold>
        </>
      )}
    </section>
  )
}

/** A prompt the page sent that the turns do not show yet, and how it fares. */
interface Pending {
  id: number
  text: string
  sent: 'ended' | 'runs' | 'sending'
}

// Decided is what the person decided from this page in a turn, a quiet
// line: what it was, how they decided, and the note that went with it.
function Decided({ t }: { t: Trace }) {
  return (
    <p class="decided">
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
// not answered, in the order it asked them.
function Asks({ c, s, d }: { c: Computer; s: Session; d: Decisions }) {
  return (
    <div class="asks">
      {d.gone && <p class="doc-note">The request this link names is no longer open.</p>}
      {d.open.map((r) => (
        <Ask key={r.id} c={c} s={s} r={r} d={d} selected={r === d.target} />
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
    <div class={cls('p', (peer || p.from) && 'is-from', sent && 'is-sent', long && !open && 'is-folded')}>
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
// under it, in a row, what the person does with the reply, and after the last
// the way to what its directory changed.
function Ended({
  c,
  id,
  s,
  turn,
  last,
  toChanges,
}: {
  c: Computer
  id: string
  s: Session | undefined
  turn: Turn
  last: boolean
  toChanges?: () => void
}) {
  const failed = !!s && s.state === 'idle' && s.kind === 'error' && s.turn === turn.id
  const why = failed && s ? failure(s) : ''
  const reply = useReply(c, id, turn)
  return (
    <>
      {turn.reply ? (
        <Markdown class="reply" src={reply.text} />
      ) : (
        !failed && <p class="marker">{c.stopped(id, turn.id) ? 'Stopped' : 'No reply'}</p>
      )}
      {failed && (
        <p class="marker is-failed">
          <Glyph kind="failed" label={false} />
          {why ? `Failed: ${why}` : 'Failed'}
        </p>
      )}
      <div class="turn-foot">
        {turn.reply && <ReplyActions reply={reply} last={last} />}
        {last && toChanges && s?.state === 'idle' && <ToChanges c={c} s={s} open={toChanges} />}
      </div>
    </>
  )
}

// ToChanges is the way from the last turn of a session to what its
// directory changed: how many files and lines, once its changes were read
// since it last reported, else only the way there, where the session says
// its directory. They are read where they show, never from here.
function ToChanges({ c, s, open }: { c: Computer; s: Session; open: () => void }) {
  const { value, error } = c.changesOf(s.id).value
  if (!value || error || !isRead(c, s))
    return whereIs({ c, s }) ? (
      <Button kind="plain" size="sm" onClick={open}>
        View changes →
      </Button>
    ) : null
  const n = value.files.length
  if (!n) return null
  const files = value.truncated ? `${n}+ files` : `${n} file${n === 1 ? '' : 's'}`
  const { added, removed } = totals(value.files)
  return (
    <Button kind="plain" size="sm" onClick={open}>
      <span class="num">
        {files} <span class="add">+{added}</span> <span class="del">−{removed}</span>
      </span>{' '}
      → Changes
    </Button>
  )
}

// whole reads the reply of a turn whole, which a read of the turns cut at
// 16 KiB, as tmag reads the turn whole: undefined for a turn it names no id
// of.
async function whole(c: Computer, id: string, turn: Turn): Promise<string | undefined> {
  if (!turn.id) return undefined
  return (await c.wholeTurn(id, turn.id))?.reply
}

// useReply is what an agent answered in a turn, and what the person does
// with it: copy it as the agent wrote it. A reply tmag cut at 16 KiB shows
// all of it once the person asks, under where they read, and is copied
// whole; where it is not read whole, what shows is copied, which says it is
// cut.
function useReply(c: Computer, id: string, turn: Turn) {
  // The reply as read whole once the person asked to see all of it.
  const [all, setAll] = useState<string>()
  const [reading, setReading] = useState(false)
  const text = all ?? turn.reply
  const short = all === undefined && cut(turn)
  const show = () => {
    if (reading) return
    setReading(true)
    whole(c, id, turn)
      .then(
        (t) => t !== undefined && setAll(t),
        (e) => say(explain(e), true),
      )
      .finally(() => setReading(false))
  }
  // A cut reply is read whole where it can be; the clipboard is written
  // within the press, as Safari requires, with what the read gives once it
  // does.
  const copy = (e: MouseEvent) => {
    const button = e.currentTarget as HTMLElement
    const read = short ? whole(c, id, turn).catch(() => undefined) : Promise.resolve(text)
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
  return { text, more: short && !!turn.id, reading, show, copy }
}

// ReplyActions are what the person does with a reply: show all of one tmag
// cut, and copy it, where the browser lets the page write to the clipboard.
// Copy follows the last reply, and a long one, where it is worth its room:
// a short reply's goes as another turn comes after it.
function ReplyActions({ reply, last }: { reply: ReturnType<typeof useReply>; last: boolean }) {
  const { text, more, reading, show, copy } = reply
  const copies = typeof navigator.clipboard?.writeText === 'function'
  const long = text.length > 280 || text.split('\n').length > 3
  return (
    <>
      {more && (
        <Button kind="plain" size="sm" icon="down" busy={reading} aria-label="Show all of the reply" onClick={show}>
          {reading ? 'Reading…' : 'Show all'}
        </Button>
      )}
      {copies && (last || long) && (
        <Button kind="plain" size="sm" aria-label="Copy the reply" onClick={copy}>
          <CopyLabel />
        </Button>
      )}
    </>
  )
}
