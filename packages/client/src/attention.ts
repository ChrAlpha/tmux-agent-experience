// What waits on the person, in what order, and the icon that says so; how
// the sessions of a project follow those that started them; and the places
// agents left, where the person may start again. It reads only what the
// watch and the places tmag lists say, and what the person saw, so that
// what it counts is right the moment an event arrives, and the same after
// a reload.

import type { Place, Session } from './contract'
import type { Seen } from './view'

/** Why a session waits on the person: it asks something, its last turn failed, or it ended a turn for them. */
export type Need = 'asks' | 'failed' | 'done'

// collected says whether an agent collects the turn a session last ended:
// tmag says that turn answered the agent's ask, and it did not fail, which
// a quota, a login or a rate limit makes the person's to fix.
export const collected = (s: Session) => !!s.answered && s.answered.turn === s.turn && s.kind !== 'error'

// needs says why a session waits on the person, if it does: it asks
// something, or it ended a turn they have not seen end that no agent
// collects. What the person saw is known once a computer's storage was
// read; until then only what asks waits.
export function needs(s: Session, seen: Seen | null): Need | null {
  if (s.state === 'blocked') return 'asks'
  if (!seen || s.state !== 'idle' || !s.turn || seen[s.id] === s.turn) return null
  if (s.kind === 'error') return 'failed'
  return collected(s) ? null : 'done'
}

/**
 * A session as the page draws it: what waits on the person, in its demand's
 * colour; what works, turning, or quiet where the page guesses it waits on
 * what tmag cannot see; what starts, before tmag knows its state; what
 * rests. A place agents left has a glyph of its own.
 */
export type Glyph = 'blocked' | 'failed' | 'unseen' | 'working' | 'quiet' | 'starting' | 'idle' | 'place'

// glyphOf draws a session by why it waits on the person, else by its state.
export function glyphOf(s: Session, need: Need | null, quiet: boolean): Glyph {
  if (need === 'asks') return 'blocked'
  if (need === 'failed') return 'failed'
  if (need === 'done') return 'unseen'
  if (s.state === 'working') return quiet ? 'quiet' : 'working'
  if (s.state === 'unknown') return 'starting'
  return 'idle'
}

/** How many sessions the page draws with each glyph that counts, each session once. */
export interface Counts {
  blocked: number
  failed: number
  /** Working, quiet and starting sessions, and panes of agents that show no session yet. */
  working: number
  unseen: number
}

// count adds up glyphs as the status line says them: once each, the
// working, quiet and starting ones together.
export function count(glyphs: Iterable<Glyph>): Counts {
  const n: Counts = { blocked: 0, failed: 0, working: 0, unseen: 0 }
  for (const g of glyphs) {
    if (g === 'blocked' || g === 'failed' || g === 'unseen') n[g]++
    else if (g === 'working' || g === 'quiet' || g === 'starting') n.working++
  }
  return n
}

const since = (s: Session) => (s.since ? Date.parse(s.since) : 0)

// triage orders what waits on the person as tmag jump goes to it: what
// asks, then turns that ended, each the longest waiting first, so that the
// person meets them in the order they came.
export function triage<E extends { s: Session }>(waits: readonly E[]): E[] {
  const asks = (e: E) => (e.s.state === 'blocked' ? 0 : 1)
  return [...waits].sort((a, b) => asks(a) - asks(b) || since(a.s) - since(b.s))
}

// iconOf is the page's icon, as the badges colour what waits on the person:
// with a mark in the colour of asks while something asks, in the accent
// while what waits only ended, and none while nothing does.
export function iconOf(waits: readonly { s: Session }[]): string {
  if (waits.some((e) => e.s.state === 'blocked')) return '/favicon-blocked.svg'
  return waits.length ? '/favicon-waiting.svg' : '/favicon.svg'
}

// onward is what waits on the person after the session id of computer c, in
// the order they wait, from the first again after the last; the first, from
// one that does not wait; none when it alone waits.
export function onward<C, E extends { c: C; s: Session }>(waits: readonly E[], c: C, id: string): E | undefined {
  const at = waits.findIndex((e) => e.c === c && e.s.id === id)
  const next = waits[(at + 1) % waits.length]
  return next && next !== waits[at] ? next : undefined
}

/** A row of a project: a session, and whether it follows the session that started it. */
export interface Followed<E> {
  e: E
  inset: boolean
}

const keyOf = (s: Session) => `${s.agent}/${s.id}`

// follow lists sessions, each in its order but those a session among them
// started, which come right after their starter, and after one another, at
// one depth whatever started their starter. A session whose starter is not
// among them, as one that ended, waits on the person or runs elsewhere, is
// listed in its order. Each row keeps its place while the sessions do,
// whatever they do.
export function follow<E extends { s: Session }>(entries: readonly E[], order: (a: E, b: E) => number): Followed<E>[] {
  const listed = new Map(entries.map((e) => [keyOf(e.s), e]))
  const by = (e: E) =>
    e.s.started_by?.session ? listed.get(`${e.s.started_by.agent}/${e.s.started_by.session}`) : undefined
  const started = new Map<E, E[]>()
  for (const e of entries) {
    const starter = by(e)
    if (starter && starter !== e) started.set(starter, [...(started.get(starter) ?? []), e])
  }
  const out: Followed<E>[] = []
  const done = new Set<E>()
  const under = (root: E) => {
    const stack = [...(started.get(root) ?? [])].sort(order).reverse()
    while (stack.length) {
      const e = stack.pop() as E
      if (done.has(e)) continue
      done.add(e)
      out.push({ e, inset: true })
      stack.push(...[...(started.get(e) ?? [])].sort(order).reverse())
    }
  }
  const sorted = [...entries].sort(order)
  for (const e of sorted) {
    const starter = by(e)
    if (done.has(e) || (starter && starter !== e)) continue
    done.add(e)
    out.push({ e, inset: false })
    under(e)
  }
  // Sessions that start one another in a ring have no root: each is listed
  // in its order.
  for (const e of sorted) {
    if (done.has(e)) continue
    done.add(e)
    out.push({ e, inset: false })
    under(e)
  }
  return out
}

// treeOf is what a place is kept by: the work tree tmag says it is in, or
// the directory itself.
export const treeOf = (place: Pick<Place, 'dir' | 'repo'>) => place.repo?.top ?? place.dir

// left is the places agents ran in lately where none runs now, one per work
// tree, latest first: a worktree of a repository whose other work trees
// are busy is left all the same. occupied holds the work trees agents run
// in now.
export function left(places: readonly Place[], occupied: ReadonlySet<string>): Place[] {
  const seen = new Set<string>()
  return [...places]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .filter((p) => {
      const tree = treeOf(p)
      if (occupied.has(tree) || seen.has(tree)) return false
      seen.add(tree)
      return true
    })
}
