// The view of one tmag instance that the page rebuilds from /v2/watch, as
// tmag/http/v2 tells a client to: a snapshot replaces sessions and panes, an
// event with a state reports its session in full, SessionEnd and Exit remove
// it, and a panes document replaces the panes. tmag's end-to-end follower
// (internal/e2e) keeps the same rules.

import type { Event, Pane, Running, Session, Turn, WatchDoc } from './contract'

export interface View {
  /** Sessions by agent and id: two agents may share an id. */
  readonly sessions: ReadonlyMap<string, Session>
  readonly panes: readonly Pane[]
}

export const empty: View = { sessions: new Map(), panes: [] }

const key = (agent: string, id: string) => `${agent}/${id}`

// session is what a snapshot's entry or a state event says a session is; a
// field left out is empty.
function session(s: Partial<Session> & Pick<Session, 'id' | 'agent' | 'state'>): Session {
  return {
    id: s.id,
    agent: s.agent,
    state: s.state,
    kind: s.kind,
    reason: s.reason,
    turn: s.turn,
    since: s.since,
    cwd: s.cwd,
    runtime: s.runtime,
    capabilities: s.capabilities ?? [],
    requests: s.requests ?? [],
    subagents: s.subagents ?? [],
    owes: s.owes ?? [],
    started_by: s.started_by,
    answered: s.answered,
    last_hook_at: s.last_hook_at,
  }
}

// apply folds one watch document into a view. It returns the view itself
// when the document changes nothing, and otherwise a new view in which only
// the sessions the document reports are new objects, so that whoever holds
// one session can tell when it changed.
export function apply(view: View, doc: WatchDoc): View {
  switch (doc.type) {
    case 'snapshot': {
      const sessions = new Map<string, Session>()
      for (const s of doc.sessions ?? []) {
        if (s.id && s.agent && s.state)
          sessions.set(key(s.agent, s.id), session({ ...s, id: s.id, agent: s.agent, state: s.state }))
      }
      return { sessions, panes: doc.panes ?? [] }
    }
    case 'panes':
      return { ...view, panes: doc.panes ?? [] }
    case 'event':
      return event(view, doc.event)
  }
}

function event(view: View, e: Event): View {
  const k = key(e.agent, e.session)
  const old = view.sessions.get(k)
  if (e.event === 'SessionEnd' || e.event === 'Exit') {
    if (!old) return view
    const sessions = new Map(view.sessions)
    sessions.delete(k)
    return { ...view, sessions }
  }
  if (!e.state) return view
  // A state keeps the instant it began until its state or kind changes;
  // an event that knows when it began says so.
  const same = old && old.state === e.state && old.kind === e.kind
  const since = e.since ?? (same ? old.since : e.time)
  const sessions = new Map(view.sessions)
  sessions.set(k, session({ ...e, id: e.session, state: e.state, since }))
  return { ...view, sessions }
}

const rank: Record<string, number> = { blocked: 0, working: 1, idle: 2 }

// sessions lists blocked, working, then idle sessions, the latest change
// first within each.
export function sessions(view: View): Session[] {
  const at = (s: Session) => (s.since ? Date.parse(s.since) : 0)
  return [...view.sessions.values()].sort((a, b) => (rank[a.state] ?? 3) - (rank[b.state] ?? 3) || at(b) - at(a))
}

// find is the session with this id, whichever agent runs it.
export function find(view: View, id: string): Session | undefined {
  for (const s of view.sessions.values()) if (s.id === id) return s
  return undefined
}

// shared says whether more than one agent runs a session by this id: tmag
// names none of them by it, and neither does the page.
export const shared = (view: View, id: string) => [...view.sessions.values()].filter((s) => s.id === id).length > 1

// paneOf is the pane that shows the session, if one does.
export function paneOf(view: View, s: Session): Pane | undefined {
  return view.panes.find((p) => p.session === s.id && p.agent === s.agent)
}

// can says whether tmag can carry a control verb to the session.
export const can = (s: Session, verb: 'send' | 'interrupt' | 'answer') => s.capabilities.includes(verb)

// ended says whether the turn tmag names for a session ended: it is idle,
// or works only on background tasks, which a turn left running as it ended
// with its reply.
export const ended = (s: Session) => s.state === 'idle' || (s.state === 'working' && s.kind === 'background')

// stoppable says whether the session runs a turn an interrupt can stop: tmag
// interrupts a session that works or waits on a prompt in a turn that has
// not ended.
export const stoppable = (s: Session) =>
  can(s, 'interrupt') && (s.state === 'working' || s.state === 'blocked') && !ended(s)

/**
 * A prompt the page sent, until the session's turns show it: which of their
 * prompts had its text, and whether the session's turn had ended and when its
 * state began, as it was sent.
 */
export interface Sent {
  /** Which of the prompts the page sent it is. */
  id: number
  text: string
  seen: ReadonlySet<string>
  ended: boolean | undefined
  since: string | undefined
}

// follows says whether the page follows a prompt it sent into the turns: a
// slash command is the agent's to run, and starts no turn.
export const follows = (text: string) => !text.trim().startsWith('/')

/**
 * The names of a turn's prompts, each its own in the session's turns: by when
 * it was given, or its words where tmag does not say when, and not by its
 * place, as a read leaves out some between the first and the last.
 */
export function promptNames(t: Turn): string[] {
  const given = new Map<string, number>()
  return t.prompts.map((p) => {
    const at = p.at ?? p.text
    const nth = given.get(at) ?? 0
    given.set(at, nth + 1)
    return `${t.id}/${at}/${nth}`
  })
}

// told names the prompts of the turns that have this text and may be the
// person's: none a transcript says another gave, but for a peer, as Claude
// Code's says of what the person sends while it works.
export const told = (turns: readonly Turn[], text: string): string[] =>
  turns.flatMap((t) => {
    const names = promptNames(t)
    return t.prompts.flatMap((p, i) =>
      p.text.trim() === text && (!p.from || p.from === 'peer') ? [names[i] as string] : [],
    )
  })

/**
 * settled is what became of the prompts sent to a session, given those of its
 * turns known for the page's: those the turns show by now, by their names,
 * and those still to come. One is no more to come once they show it, or once
 * the turn the session ran has ended since it was sent: its turns are written
 * by then, in words the page may not recognize.
 */
export function settled(
  sent: readonly Sent[],
  turns: readonly Turn[],
  s: Session | undefined,
  ours: ReadonlyMap<string, number> = new Map(),
): { ours: ReadonlyMap<string, number>; unread: Sent[] } {
  const all = new Map(ours)
  const unread = sent.filter((p) => {
    const name = told(turns, p.text).find((n) => !p.seen.has(n) && !all.has(n))
    if (name) all.set(name, p.id)
    return !name && !(s && ended(s) && s.since !== p.since)
  })
  return { ours: all, unread }
}

// unwritten says whether the turn a session last ended has no reply in its
// turns yet: an agent may write the reply after the hook that reported the
// end, as Claude Code may after its Stop hook.
export function unwritten(s: Session | undefined, turns: readonly Turn[]): boolean {
  const last = turns[turns.length - 1]
  return !!s?.turn && ended(s) && last?.id === s.turn && !last.reply
}

// lags says whether a session's last turn, as read, lags what tmag reports
// of it: tmag names a turn the read does not show yet, or the reply to it
// once it ended. Nothing lags before a read.
export function lags(s: Session | undefined, last: Turn | null | undefined): boolean {
  if (!s?.turn || last === undefined) return false
  return !last || last.id !== s.turn || unwritten(s, [last])
}

// cut says whether tmag cut a turn's reply at its bound, 16 KiB.
export const cut = (t: Turn): boolean => t.cut === true

// failure is why a session's last turn failed, in words, when tmag says.
export const failure = (s: Session) =>
  s.state === 'idle' && s.kind === 'error' && s.reason ? s.reason.replaceAll('_', ' ') : ''

// helpers says how many subagents a session runs, if it runs any.
export function helpers(s: Session): string {
  const n = s.subagents.length
  return n ? `${n} subagent${n === 1 ? '' : 's'}` : ''
}

// place names a session by its working directory's last element.
export function place(s: Session): string {
  return s.cwd?.split('/').filter(Boolean).pop() ?? s.id.slice(0, 8)
}

// ago is how long ago an instant was, in its largest unit; under a minute,
// which the lists' clock ticks too slowly to count in seconds, now.
export function ago(iso: string | undefined, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso ?? '')) / 1000))
  if (!Number.isFinite(s)) return ''
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

// clock is the time of day an instant was, as the person's clock shows it.
export function clock(at: number): string {
  const d = new Date(at)
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

// asOf is when what the page shows of a computer that stopped answering was
// last heard, which is what it shows as of; none, when it never answered.
export const asOf = (at: number): string => (at ? `as of ${clock(at)}` : 'not answering')

// status says what a session is doing, in a few words: what it asks is its
// first request's, as a plan, which blocks it as a permission does, asks
// to be approved.
export function status(s: Session): string {
  switch (s.state) {
    case 'blocked': {
      const kind = s.requests[0]?.kind ?? s.kind
      return kind === 'question' ? 'asks a question' : kind === 'plan' ? 'asks to approve a plan' : 'asks permission'
    }
    case 'working':
      return s.kind === 'background' ? 'background tasks' : s.kind === 'compacting' ? 'compacting' : 'working'
    case 'idle':
      return s.kind === 'error' ? 'stopped by an error' : 'idle'
    case 'unknown':
      return 'no state yet'
    default:
      return s.state
  }
}

/**
 * What the person saw of each session of a computer: the turn it last ended
 * while they looked.
 */
export type Seen = Readonly<Record<string, string>>

// done says whether a session ended a turn the person has not seen it end.
export const done = (s: Session, seen: Seen) => s.state === 'idle' && !!s.turn && seen[s.id] !== s.turn

// look is what the person has seen once they look at a session: the turn it
// last ended, if the turn tmag names has ended. A turn that runs while they
// look is seen once it ends with them still looking.
export function look(seen: Seen, s: Session): Seen {
  if (!ended(s) || !s.turn || seen[s.id] === s.turn) return seen
  return { ...seen, [s.id]: s.turn }
}

// firstSeen is what the person is taken to have seen of a computer the page
// has never shown: the turns its sessions last ended. What runs then is done
// once it ends.
export function firstSeen(view: View): Seen {
  const seen: Record<string, string> = {}
  for (const s of view.sessions.values()) if (ended(s) && s.turn) seen[s.id] = s.turn
  return seen
}

// kept is what was seen of the sessions a view still shows.
export function kept(seen: Seen, view: View): Seen {
  const ids = new Set([...view.sessions.values()].map((s) => s.id))
  const left = Object.entries(seen).filter(([id]) => ids.has(id))
  return left.length === Object.keys(seen).length ? seen : Object.fromEntries(left)
}

/** Another session of the computer a session is tied to by an ask. */
export interface Tie {
  s: Session
  kind: 'final' | 'reply'
}

// workingFor is whom a session owes answers: the sessions that asked it, by
// what they asked for, as tmag reports them.
export function workingFor(view: View, s: Session): Tie[] {
  return s.owes.flatMap((o) => {
    const asker = o.to.session && view.sessions.get(key(o.to.agent, o.to.session))
    return asker ? [{ s: asker, kind: o.kind }] : []
  })
}

// waitsFor is whom a session asked and waits on: the sessions that owe it.
export function waitsFor(view: View, s: Session): Tie[] {
  return [...view.sessions.values()].flatMap((other) =>
    other.owes.filter((o) => o.to.session === s.id && o.to.agent === s.agent).map((o) => ({ s: other, kind: o.kind })),
  )
}

// starter is the session that started a session, while the view shows it.
export const starter = (view: View, s: Session) =>
  s.started_by?.session ? view.sessions.get(key(s.started_by.agent, s.started_by.session)) : undefined

// answering is the session whose ask the turn a session last ended
// answered, while the view shows it: an agent collects that turn.
export const answering = (view: View, s: Session) =>
  s.answered && s.answered.turn === s.turn && s.answered.to.session
    ? view.sessions.get(key(s.answered.to.agent, s.answered.to.session))
    : undefined

/** How a session is tied to another, in a few words. */
export type TieWords = 'working for' | 'owes a reply to' | 'waits for' | 'asked' | 'started by' | 'answered'

// ties says, in a few words each, how a session works with others: for
// whom, on whom it waits, whose ask its last turn answered, and who
// started it.
export function ties(view: View, s: Session): { text: TieWords; s: Session }[] {
  const by = starter(view, s)
  const to = answering(view, s)
  return [
    ...workingFor(view, s).map((t) => ({
      text: t.kind === 'final' ? ('working for' as const) : ('owes a reply to' as const),
      s: t.s,
    })),
    ...waitsFor(view, s).map((t) => ({
      text: t.kind === 'final' ? ('waits for' as const) : ('asked' as const),
      s: t.s,
    })),
    ...(to ? [{ text: 'answered' as const, s: to }] : []),
    ...(by ? [{ text: 'started by' as const, s: by }] : []),
  ]
}

// windowLabel is the name of a pane's window, where the person or a start
// gave it one that says more than where it runs: not what tmux named it
// after the pane's command, nor a name its place already says, as its
// project's, its branch or its directory's.
export function windowLabel(p: Pane | undefined, said: readonly (string | undefined)[] = []): string {
  const w = p?.window?.trim()
  return w && w !== p?.command && !said.includes(w) ? w : ''
}

// label is the name the window that shows a session was given.
export const label = (view: View, s: Session, said: readonly (string | undefined)[] = []) =>
  windowLabel(paneOf(view, s), said)

/**
 * What a computer's sessions run, as its last read of them said: when tmag
 * read them, by the computer's clock, and when the page had the read, by
 * its own, so that how long a call has run is counted on one clock.
 */
export interface Pulse {
  at: number
  received: number
  runs: ReadonlyMap<string, Running>
}

// run is what a pulse read of a session's turn, while it works: one of
// another turn or state says nothing of this one.
export function run(pulse: Pulse | undefined, s: Session): Running | undefined {
  const r = pulse?.runs.get(key(s.agent, s.id))
  return r && s.state === 'working' && r.state === 'working' && r.turn === s.turn ? r : undefined
}

// span is a duration in its largest unit, for one of a minute or more, as
// a list's line says it, or in words.
export function span(ms: number, words = false): string {
  const m = Math.floor(ms / 60_000)
  const [n, unit] = m < 60 ? [m, 'minute'] : m < 1440 ? [Math.floor(m / 60), 'hour'] : [Math.floor(m / 1440), 'day']
  return words ? `${n} ${unit}${n === 1 ? '' : 's'}` : `${n}${unit[0]}`
}

// hostNow is the time by the computer's clock, as its last pulse read set
// it, which the page's own may not keep with; by the page's, before one.
// The lists' clock ticks behind: a read it has not caught up with is as
// old as it came.
export const hostNow = (pulse: Pulse | undefined, now: number) =>
  pulse ? pulse.at + Math.max(0, now - pulse.received) : now

// How long tmag hears nothing from a session that works, with no tool
// running, before the page guesses it may wait on what tmag cannot see.
export const quietAfter = 5 * 60_000

// How old a pulse may be for its silence to say anything.
const fresh = 30_000

/**
 * What a working session's line says of its progress: the call it runs, by
 * its tool, with how many more beside it; its subagents; or the guess that it
 * is quiet; and for how long, in ms.
 */
export type Step = { text: string; ms: number } & (
  | { kind: 'call'; tool: string; more: number }
  | { kind: 'subagents' | 'quiet' }
)

// step is what a working session does now, by a pulse read of the last
// half minute: its oldest running call, once it has run a minute, with how
// many more of a minute or more run beside it; else its subagents; else,
// as a guess, how long tmag heard nothing from it while no tool runs, from
// five minutes on, where nothing else explains the silence: a session that
// works on its own, in a pane, on a computer that answers, that no agent's
// final answer keeps waiting.
export function step(view: View, s: Session, pulse: Pulse | undefined, live: boolean, now: number): Step | null {
  const r = pulse && now - pulse.received <= fresh ? run(pulse, s) : undefined
  const host = hostNow(pulse, now)
  const long = (r?.calls ?? []).filter((c) => c.since && host - Date.parse(c.since) >= 60_000)
  const first = long[0]
  if (first?.since) {
    const more = long.length - 1
    const ms = host - Date.parse(first.since)
    return { text: `${first.tool} ${span(ms)}${more ? ` +${more}` : ''}`, kind: 'call', ms, tool: first.tool, more }
  }
  if (s.subagents.length) return { text: helpers(s), kind: 'subagents', ms: 0 }
  if (!r || r.calls.length) return null
  if (s.kind || !live || !paneOf(view, s) || waitsFor(view, s).some((t) => t.kind === 'final')) return null
  // The latest word of it, the read's or one the watch reported since.
  const heard = Math.max(...[r.last_hook_at, r.since, s.last_hook_at, s.since].map((t) => Date.parse(t ?? '') || 0))
  if (!heard || host - heard < quietAfter) return null
  return { text: `quiet ${span(host - heard)}`, kind: 'quiet', ms: host - heard }
}

export { agentName } from './agents'
