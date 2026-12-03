import './Row.css'
import { type ComponentChildren, Fragment } from 'preact'
import { useEffect } from 'preact/hooks'
import type { Computer } from '../computer'
import type { Request, Session, Turn } from '../contract'
import { answered } from '../explain'
import { snippet, unprompted } from '../places'
import { ask, asked, permission, quick, shown, unanswerable, whole } from '../requests'
import { hash } from '../route'
import {
  type Bare,
  called,
  computers,
  type Entry,
  labelOf,
  need,
  now,
  paneLabel,
  paneWhere,
  route,
  title,
  whereIs,
} from '../store'
import { agentName, ago, asOf, can, failure, helpers, run, starter, status, step, ties, unwritten } from '../view'
import { Lamp, native } from './axiom'
import { Decision } from './Decision'
import { useAction } from './kit/action'
import { Button } from './kit/Button'
import { cls } from './kit/cls'
import { say } from './kit/Snackbar'
import { Place } from './kit/Tag'

// Row is a session in a list: the name its window was given, or where it
// runs (its project among what waits on the person, its agent among a
// project's sessions) and where in its project; what it does, and while it
// works, the step it is at; how it ties to another session; and what it
// last said, was asked, or says it works on. An edge in the margin says
// whether it asks something, failed, ended a turn for the person, or
// works. A permission to run a command the row shows whole, or a question
// with a few short options, is answered right there, and a turn whose
// reply it shows is marked seen there; anything else it asks opens the
// session. A session listed right after the one that started it is set in,
// and says so only to what reads the page aloud. A computer that stopped
// answering shows its sessions as they were when it last did, with nothing
// to do on them.
export function Row({ e, in: inProject = false, inset = false }: { e: Entry; in?: boolean; inset?: boolean }) {
  const { c, s } = e
  const w = whereIs(e)
  const why = need(e)
  const live = c.live.value
  const several = computers.value.length > 1
  // A session's last turn is read for the list as its state or turn changes:
  // what it was asked as it begins, and what it answered as it ends. A
  // transcript that does not show yet the turn tmag reports, or the reply to
  // it once it ended, as Claude Code may write after its Stop hook, is read
  // again every second, three times.
  const at = `${s.state}/${s.kind}/${s.turn}`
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
  const ended = why === 'done' || why === 'failed'
  const label = labelOf(e)
  const name = label || (inProject ? agentName(s.agent) : (w?.name ?? s.id.slice(0, 8)))
  const view = c.view.value
  // An inset row stands under the session that started it, which says it.
  const all = ties(view, s).filter((t) => !inset || t.text !== 'started by')
  const tie = all[0]
  const alike = tie ? all.filter((t) => t.text === tie.text).length - 1 : 0
  const by = inset ? starter(view, s) : undefined
  const doing = s.state === 'working' ? step(view, s, c.pulse.value.value, live, now.value) : null
  const request = s.state === 'blocked' ? s.requests.find((r) => !c.decided.value.has(r.id)) : undefined
  const r = route.value
  const open = r.name === 'session' && r.at === c.name && r.id === s.id
  return (
    <li
      class={cls(
        'row',
        s.state,
        why && 'waits',
        why === 'done' && 'done',
        why === 'failed' && 'failed',
        inset && 'inset',
        !live && 'stale',
        open && 'current',
      )}
    >
      <ax-pressure class="row-press" onDragStartCapture={native}>
        <Lamp />
        <a
          class="row-link"
          href={hash({ name: 'session', at: c.name, id: s.id })}
          aria-current={open ? 'page' : undefined}
        >
          <span class="line1">
            <span class="name">{name}</span>
            <Place w={w} />
            <span class="when">{live ? ago(s.since, now.value) : asOf(c.heard.value)}</span>
          </span>
          <span class="meta">
            {by && <span class="hidden">started by {called(c, by, s)}, </span>}
            {join([
              // A window's name in its title, the project's says where it runs.
              !inProject && label && w?.name,
              (!inProject || label) && agentName(s.agent),
              word(s, ended),
              failure(s),
              doing && <span class={cls('step', doing.kind)}>{doing.text}</span>,
              tie && `${tie.text} ${called(c, tie.s, s)}${alike ? ` +${alike}` : ''}`,
              doing?.kind !== 'subagents' && helpers(s),
              several && !inProject && title(c),
            ])}
          </span>
          {request ? <Asking c={c} s={s} r={request} /> : <Said c={c} s={s} full={!!why} />}
        </a>
      </ax-pressure>
      {request && live && !open && <Quick key={request.id} c={c} s={s} r={request} name={name} />}
      {!request && ended && live && !open && <Seen c={c} s={s} />}
    </li>
  )
}

// PaneRow is a pane whose agent shows no session yet, in a list: where it
// runs, as its session will be named (its project in the inbox, its agent
// among a project's rows), that it shows no session yet, and the way to its
// screen, where the agent may ask something first, as a trust dialog or its
// picker of conversations.
export function PaneRow({ b, in: inProject = false }: { b: Bare; in?: boolean }) {
  const { c, p } = b
  const w = paneWhere(b)
  const live = c.live.value
  const several = computers.value.length > 1
  const agent = agentName(p.agent ?? '')
  const label = paneLabel(b)
  const pane = `${p.server}:${p.id}`
  const r = route.value
  const open = r.name === 'pane' && r.at === c.name && (r.pane === pane || r.pane === p.id)
  return (
    <li class={cls('row', !live && 'stale', open && 'current')}>
      <ax-pressure class="row-press" onDragStartCapture={native}>
        <Lamp />
        <a class="row-link" href={hash({ name: 'pane', at: c.name, pane })} aria-current={open ? 'page' : undefined}>
          <span class="line1">
            <span class="name">{label || (inProject ? agent : (w?.name ?? agent))}</span>
            <Place w={w} />
            {!live && <span class="when">{asOf(c.heard.value)}</span>}
          </span>
          <span class="meta">
            {join([(!inProject || label) && agent, 'no session yet', several && !inProject && title(c)])}
          </span>
        </a>
      </ax-pressure>
    </li>
  )
}

// join sets the parts of a line apart with a middle dot, as text, so that
// what reads the line reads them apart too.
export function join(parts: (ComponentChildren | false | undefined | null | '')[]): ComponentChildren[] {
  const shown = parts.filter((p) => p !== false && p !== undefined && p !== null && p !== '')
  // biome-ignore lint/suspicious/noArrayIndexKey: a line's parts keep their places
  return shown.flatMap((p, i) => [...(i ? [' · '] : []), <Fragment key={i}>{p}</Fragment>])
}

// word is what a session does, in the ink of its state, for a line about
// it; a session that only rests says nothing, as it has no colour.
export function word(s: Session, ended = false): ComponentChildren {
  if (s.state === 'idle' && !ended && s.kind !== 'error') return ''
  const kind =
    s.state === 'blocked' ? 'blocked' : s.state === 'working' ? 'working' : s.kind === 'error' ? 'error' : 'ended'
  return <span class={cls('word', kind)}>{ended && s.kind !== 'error' ? 'done' : status(s)}</span>
}

// current is the last turn read when it is the turn tmag reports the session
// in, or tmag names none: a list never shows an older turn's answer as the
// latest.
const current = (s: Session, last: Turn | null): Turn | null => (last && (!s.turn || last.id === s.turn) ? last : null)

// Said is what a session says it works on while it works, as its pane's
// title names it, else what it was last asked, without the line tmag
// writes over an agent's prompt; and what it last answered once it is idle.
function Said({ c, s, full }: { c: Computer; s: Session; full: boolean }) {
  const works = s.state === 'working' ? run(c.pulse.value.value, s)?.title : undefined
  if (works) return <span class={cls('said', 'asked', full && 'full')}>{works}</span>
  const last = current(s, c.latest(s.id) ?? null)
  if (!last) return null
  const prompt = unprompted(last.prompts[last.prompts.length - 1]?.text ?? '')
  const text = s.state === 'idle' && last.reply ? last.reply : prompt
  if (!text) return null
  return <span class={cls('said', s.state !== 'idle' && 'asked', full && 'full')}>{snippet(text)}</span>
}

// Seen marks seen, from the list, a turn a session ended for the person,
// where the row shows its reply: it waits on them no more, as when they
// open the session.
function Seen({ c, s }: { c: Computer; s: Session }) {
  const last = current(s, c.latest(s.id) ?? null)
  if (!last?.reply || last.id !== s.turn) return null
  return (
    <div class="quick">
      <Button compact kind="neutral" onClick={() => c.looked(s.id)}>
        Seen
      </Button>
    </div>
  )
}

// Asking is what a session asks the person, read as its request is.
function Asking({ c, s, r }: { c: Computer; s: Session; r: Request }) {
  useEffect(() => {
    if (c.can('request')) c.loadRequest(s.id, r.id)
  }, [c, s, r.id])
  const read = c.requestOf(r.id).value
  const input = read.value?.input
  const all = !read.error && permission(r) ? whole(input) : undefined
  const what = all ?? (permission(r) ? shown(input) : undefined)
  // What is asked, where it tells more than the line about the session
  // does: the question, or the tool a permission is for.
  const line = r.kind === 'question' ? asked(input)?.[0]?.question : permission(r) ? ask(r) : undefined
  if (!line && !what) return null
  return (
    <span class="asks">
      {line && <span class="ask">{line}</span>}
      {what && <code class={cls(all && 'whole')}>{what}</code>}
    </span>
  )
}

// Quick answers in the list what the row shows all of: a permission to run
// a command it shows in full, or a question with a few short options to
// pick one of. Anything else is answered on the request itself; a request
// nothing on the computer can carry an answer to any more is answered on
// the agent's own screen.
function Quick({ c, s, r, name }: { c: Computer; s: Session; r: Request; name: string }) {
  const action = useAction()
  const read = c.requestOf(r.id).value
  const answerable = can(s, 'answer') && c.can('answer')
  const decide = (decision: 'allow' | 'deny', extra: { answers?: Record<string, string> } = {}) =>
    void action
      .run('answer', () => c.act({ verb: 'answer', target: s.id, request: r.id, decision, ...extra }))
      .then((ok) => {
        if (ok) say(answered(r, decision, extra.answers, name))
      })
  // What could not be read again may be out of date: it is answered on the request.
  const input = read.error ? undefined : read.value?.input
  const command = answerable && permission(r) ? whole(input) : undefined
  const one = answerable && r.kind === 'question' ? quick(input) : undefined
  let body: ComponentChildren
  if (unanswerable(read.error)) {
    body = (
      <Button compact href={hash({ name: 'session', at: c.name, id: s.id, view: 'screen' })}>
        Answer on its screen
      </Button>
    )
  } else if (command) {
    body = <Decision compact busy={action.busy} decide={decide} />
  } else if (one) {
    body = (
      <div class="options">
        {one.options?.map((o, i) => (
          <Button
            key={o.label}
            compact
            class={cls(i === 0 && 'hang')}
            disabled={action.busy}
            onClick={() => decide('allow', { answers: { [one.question]: o.label } })}
          >
            {o.label}
          </Button>
        ))}
      </div>
    )
  } else {
    body = (
      <Button compact href={hash({ name: 'session', at: c.name, id: s.id, request: r.id })}>
        {r.kind === 'question' ? 'Answer' : 'Review'}
      </Button>
    )
  }
  return (
    <div class={cls('quick', one && 'picks')}>
      {action.error && (
        <p class="error" role="alert">
          {action.error}
        </p>
      )}
      {body}
    </div>
  )
}
