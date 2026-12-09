// A session's turns as the page shows them: those before the turns its
// last read gave, read a page at a time as the person asks or kept as they
// left that read, then those; and what a turn says of its way to its
// reply: the updates its agent wrote, and how long it took.

import type { Session, Turn, TurnsDoc, Update } from './contract'

/** The turns a session shows before those its last read gave, oldest first. */
export interface Earlier {
  readonly turns: readonly Turn[]
  /** Whether its transcript holds a turn before the first turn shown, where tmag says. */
  readonly more?: boolean
}

export const none: Earlier = { turns: [] }

/** The turns a session shows: those before, then those its last read gave. */
export const shown = (e: Earlier, last: readonly Turn[]): readonly Turn[] =>
  e.turns.length ? [...e.turns, ...last] : last

// first is the id of the first turn shown, which a read of those before it names.
const first = (e: Earlier, last: readonly Turn[]) => (e.turns[0] ?? last[0])?.id ?? ''

/** The turn a read of the turns before those shown names, while the transcript holds some: undefined while it holds none, or tmag does not say. */
export const cursor = (e: Earlier, last: readonly Turn[]): string | undefined => (e.more && first(e, last)) || undefined

/**
 * carry is what shows before a session's turns once a read of them gave
 * next, after was: the turns that left it stay, after those before them,
 * as long as next follows on from was; else what showed before no longer
 * leads up to next, as after more turns than a read gives, and goes.
 * earlier is what the read said of the turns before its first.
 */
export function carry(e: Earlier, was: readonly Turn[] | undefined, next: readonly Turn[], earlier?: boolean): Earlier {
  const id = next[0]?.id
  const at = id && was ? was.findIndex((t) => t.id === id) : -1
  if (at < 0 || !was) return earlier === undefined ? none : { turns: [], more: earlier }
  const turns = [...e.turns, ...was.slice(0, at)]
  // What there is before the first turn shown is what the read that gave it said.
  const more = turns.length ? e.more : earlier
  return more === undefined ? { turns } : { turns, more }
}

/**
 * paged is what shows before a session's turns once a read of those before
 * the turn before names gave doc: its turns, before those that showed, as
 * long as that turn is still the first shown.
 */
export function paged(e: Earlier, last: readonly Turn[], before: string, doc: TurnsDoc): Earlier {
  if (first(e, last) !== before) return e
  return { turns: [...doc.turns, ...e.turns], more: doc.earlier === true }
}

/** The turn a session runs, of those read: the last, where the session works or asks and tmag reports it in that turn, or names none. */
export const running = (s: Session | undefined, last: Turn | null | undefined): Turn | undefined =>
  s && (s.state === 'working' || s.state === 'blocked') && last && (!s.turn || s.turn === last.id) ? last : undefined

/** What a working session's row says its agent wrote last in the turn it runs. */
export const lastWord = (s: Session, last: Turn | null | undefined): Update | undefined =>
  s.state === 'working' ? running(s, last)?.updates?.at(-1) : undefined

/** How many updates a turn's agent wrote, those a read of its turns left out too. */
export const updateCount = (t: Turn) => (t.updates?.length ?? 0) + (t.earlier_updates ?? 0)

/** How long a turn took, or has run as far as it wrote, in ms, where tmag says. */
export function took(t: Turn): number | undefined {
  const ms = Date.parse(t.until ?? '') - Date.parse(t.since ?? '')
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined
}

/** A duration in its largest units: seconds under a minute, minutes under an hour, else hours and minutes. */
export function lasted(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`
}

/** What a turn that ended says of its way to its reply, the parts known: how long it took, how many updates it wrote. */
export function course(t: Turn): string[] {
  const ms = took(t)
  const n = updateCount(t)
  return [ms === undefined ? '' : lasted(ms), n ? `${n} update${n === 1 ? '' : 's'}` : ''].filter(Boolean)
}

/**
 * The updates of a turn the page has, oldest first: those its read gave,
 * or those a read of it whole gave, followed by those later reads of the
 * turns gave since, as a running turn writes more; and how many before
 * them it does not have, which a read of the turn whole gives.
 */
export function timeline(t: Turn, whole?: readonly Update[]): { updates: readonly Update[]; missing: number } {
  const read = t.updates ?? []
  const missing = t.earlier_updates ?? 0
  if (!whole) return { updates: read, missing }
  const since = read.length + missing - whole.length
  if (since <= 0) return { updates: whole, missing: 0 }
  if (since > read.length) return { updates: read, missing }
  return { updates: [...whole, ...read.slice(read.length - since)], missing: 0 }
}
