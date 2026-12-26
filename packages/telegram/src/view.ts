// Rebuilds the view of one tmag instance from /v2/watch, following the same
// rules as tmag/http/v2, packages/client/src/view.ts and internal/e2e.

import type { Event, Pane, Session, WatchDoc } from './contract.ts'

export interface View {
  readonly sessions: ReadonlyMap<string, Session>
  readonly panes: readonly Pane[]
}

export const empty: View = { sessions: new Map(), panes: [] }

export const sessionKey = (agent: string, id: string): string => `${agent}/${id}`

function normalize(s: Partial<Session> & Pick<Session, 'id' | 'agent' | 'state'>): Session {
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
    answered: s.answered,
  }
}

export function apply(view: View, doc: WatchDoc): View {
  switch (doc.type) {
    case 'snapshot': {
      const sessions = new Map<string, Session>()
      for (const s of doc.sessions ?? []) {
        if (s.id && s.agent && s.state) {
          sessions.set(sessionKey(s.agent, s.id), normalize({ ...s, id: s.id, agent: s.agent, state: s.state }))
        }
      }
      return { sessions, panes: doc.panes ?? [] }
    }
    case 'panes':
      return { ...view, panes: doc.panes ?? [] }
    case 'event':
      return applyEvent(view, doc.event)
  }
}

function applyEvent(view: View, e: Event): View {
  const k = sessionKey(e.agent, e.session)
  const old = view.sessions.get(k)
  if (e.event === 'SessionEnd' || e.event === 'Exit') {
    if (!old) return view
    const sessions = new Map(view.sessions)
    sessions.delete(k)
    return { ...view, sessions }
  }
  if (!e.state) return view
  const same = old && old.state === e.state && old.kind === e.kind
  const since = e.since ?? (same ? old.since : e.time)
  const sessions = new Map(view.sessions)
  sessions.set(k, normalize({ ...e, id: e.session, state: e.state, since }))
  return { ...view, sessions }
}

const rank: Record<string, number> = { blocked: 0, working: 1, idle: 2 }

// sessions lists blocked, working, then idle sessions, oldest waiting first
// within blocked and latest change first otherwise.
export function sessions(view: View): Session[] {
  const at = (s: Session) => (s.since ? Date.parse(s.since) || 0 : 0)
  return [...view.sessions.values()].sort((a, b) => {
    const ra = rank[a.state] ?? 3
    const rb = rank[b.state] ?? 3
    if (ra !== rb) return ra - rb
    return a.state === 'blocked' ? at(a) - at(b) : at(b) - at(a)
  })
}

export function paneOf(view: View, s: Session): Pane | undefined {
  return view.panes.find((p) => p.session === s.id && p.agent === s.agent)
}

export function shared(view: View, id: string): boolean {
  let count = 0
  for (const s of view.sessions.values()) {
    if (s.id === id && ++count > 1) return true
  }
  return false
}

// targetOf returns an unambiguous tmag target for session s.
export function targetOf(view: View, s: Session): string {
  if (shared(view, s.id)) {
    const p = paneOf(view, s)
    if (p) return `${p.server}:${p.id}`
  }
  return s.id
}

// selectorOf returns the shortest unambiguous selector for s in /list output:
// a pane target when two agents share the exact full id, otherwise the
// shortest prefix of at least 8 characters unique among live sessions
// (matching tmag's own idNames for timestamp-prefixed Codex IDs).
export function selectorOf(view: View, s: Session): string {
  if (shared(view, s.id)) {
    const p = paneOf(view, s)
    if (p) return `${p.server}:${p.id}`
    return s.id
  }
  let n = Math.min(8, s.id.length)
  for (const other of view.sessions.values()) {
    if (other.id === s.id) continue
    let common = 0
    while (common < s.id.length && common < other.id.length && s.id[common] === other.id[common]) {
      common++
    }
    n = Math.max(n, Math.min(common + 1, s.id.length))
  }
  return s.id.slice(0, n)
}

export const can = (s: Session, verb: 'send' | 'interrupt' | 'answer'): boolean => s.capabilities.includes(verb)

export const ended = (s: Session): boolean => s.state === 'idle' || (s.state === 'working' && s.kind === 'background')

export const stoppable = (s: Session): boolean =>
  can(s, 'interrupt') && (s.state === 'working' || s.state === 'blocked') && !ended(s)

// collected reports whether another agent's `send --wait` collects this turn
// without an error that needs the person's attention.
export const collected = (s: Session): boolean => !!s.answered && s.answered.turn === s.turn && s.kind !== 'error'

export function place(s: Session): string {
  const base = s.cwd?.split('/').filter(Boolean).pop()
  return base || s.id.slice(0, 8)
}

export function label(view: View, s: Session): string {
  const p = paneOf(view, s)
  const w = p?.window?.trim()
  const dir = place(s)
  if (w && w !== p?.command && w !== dir) return `${w} (${dir})`
  return dir
}
