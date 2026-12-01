import './Row.css'
import { type ComponentChildren, Fragment } from 'preact'
import { useEffect } from 'preact/hooks'
import type { Computer } from '../computer'
import type { Request, Session, Turn } from '../contract'
import { answered } from '../explain'
import { snippet } from '../places'
import { ask, asked, permission, quick, shown, unanswerable, whole } from '../requests'
import { hash } from '../route'
import { type Bare, computers, type Entry, needs, now, paneWhere, route, title, whereIs } from '../store'
import { agentName, ago, asOf, can, failure, helpers, status, ties, unwritten } from '../view'
import { Lamp, native } from './axiom'
import { Decision } from './Decision'
import { useAction } from './kit/action'
import { Button } from './kit/Button'
import { cls } from './kit/cls'
import { say } from './kit/Snackbar'
import { Place } from './kit/Tag'

// Row is a session in a list: where it runs (its project in the inbox, the
// agent and where in the project among a project's sessions), what it
// does, and what it last said or was asked. An edge in the margin says
// whether it waits on the person, works, or ended a turn they have not
// seen. A permission to run a command the row shows whole, or a question
// with a few short options, is answered right there; anything else it asks
// opens the session. A computer that stopped answering shows its sessions
// as they were when it last did, with nothing to do on them.
export function Row({ e, in: inProject = false }: { e: Entry; in?: boolean }) {
  const { c, s } = e
  const w = whereIs(e)
  const waits = needs(e)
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
  const ended = waits && s.state === 'idle'
  const name = inProject ? agentName(s.agent) : (w?.name ?? s.id.slice(0, 8))
  const tie = ties(c.view.value, s)[0]
  const request = s.state === 'blocked' ? s.requests.find((r) => !c.answered.value.has(r.id)) : undefined
  const r = route.value
  const open = r.name === 'session' && r.at === c.name && r.id === s.id
  return (
    <li class={cls('row', s.state, waits && 'waits', ended && 'done', !live && 'stale', open && 'current')}>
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
            {join([
              !inProject && agentName(s.agent),
              word(s, ended),
              failure(s),
              tie && `${tie.text} ${whereIs({ c, s: tie.s })?.name ?? tie.s.id.slice(0, 8)}`,
              helpers(s),
              several && !inProject && title(c),
            ])}
          </span>
          {request ? <Asking c={c} s={s} r={request} /> : <Said c={c} s={s} full={waits} />}
        </a>
      </ax-pressure>
      {request && live && !open && <Quick key={request.id} c={c} s={s} r={request} name={name} />}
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
  const pane = `${p.server}:${p.id}`
  const r = route.value
  const open = r.name === 'pane' && r.at === c.name && (r.pane === pane || r.pane === p.id)
  return (
    <li class={cls('row', !live && 'stale', open && 'current')}>
      <ax-pressure class="row-press" onDragStartCapture={native}>
        <Lamp />
        <a class="row-link" href={hash({ name: 'pane', at: c.name, pane })} aria-current={open ? 'page' : undefined}>
          <span class="line1">
            <span class="name">{inProject ? agent : (w?.name ?? agent)}</span>
            <Place w={w} />
            {!live && <span class="when">{asOf(c.heard.value)}</span>}
          </span>
          <span class="meta">{join([!inProject && agent, 'no session yet', several && !inProject && title(c)])}</span>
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

// Said is what a session was last asked while it works, and what it last
// answered once it is idle.
function Said({ c, s, full }: { c: Computer; s: Session; full: boolean }) {
  const last = current(s, c.latest(s.id) ?? null)
  if (!last) return null
  const prompt = last.prompts[last.prompts.length - 1]?.text ?? ''
  const text = s.state === 'idle' && last.reply ? last.reply : prompt
  if (!text) return null
  return <span class={cls('said', s.state !== 'idle' && 'asked', full && 'full')}>{snippet(text)}</span>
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
