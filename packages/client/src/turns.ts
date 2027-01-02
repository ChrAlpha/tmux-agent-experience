// A session's turns as the page shows them: those before the turns its
// last read gave, read a page at a time as the person asks or kept as they
// left that read, then those; and what a turn says of its way to its
// reply: the updates its agent wrote, and how long it took.

import type { Session, Turn, TurnsDoc, Update } from './contract'
import { ended } from './view'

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

/** The turn a read of the turns before those shown names, while the transcript holds some: undefined while it holds none, or tmag does not say, as of a declared agent. */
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

/** The turn a session runs, of those read: the last, where the session works or asks in a turn that has not ended, and tmag reports it in that turn, or names none. */
export const running = (s: Session | undefined, last: Turn | null | undefined): Turn | undefined =>
  s && (s.state === 'working' || s.state === 'blocked') && !ended(s) && last && (!s.turn || s.turn === last.id)
    ? last
    : undefined

/** What a working session's row says its agent wrote last in the turn it runs. */
export const lastWord = (s: Session, last: Turn | null | undefined): Update | undefined =>
  s.state === 'working' ? running(s, last)?.updates?.at(-1) : undefined

/** How many updates a turn's agent wrote, those a read of its turns left out too. */
export const updateCount = (t: Turn) => (t.updates?.length ?? 0) + (t.earlier_updates ?? 0)

/** What the page holds of the updates a turn's agent wrote: those from the one of index `from` on, of all it wrote. */
export interface Held {
  readonly from: number
  readonly updates: readonly Update[]
}

/** What a read of a turn gives of its updates: a read of the turns leaves out all but the last. */
export const held = (t: Turn): Held => ({ from: t.earlier_updates ?? 0, updates: t.updates ?? [] })

// whole says whether an update is one tmag cut, whole.
const whole = (u: Update | undefined, of: Update): u is Update =>
  !!u && !u.cut && !!of.cut && u.text.startsWith(of.text.slice(0, -1))

/**
 * merged is what the page holds of a turn's updates once a later read of the
 * turns gave next: what it held of those the read left out or cut stays. A
 * read that does not follow on from what it held is all it holds.
 */
export function merged(was: Held | undefined, next: Held): Held {
  if (!was || next.from > was.from + was.updates.length || next.from + next.updates.length < was.from) return next
  const before = was.updates.slice(0, Math.max(0, next.from - was.from))
  const updates = next.updates.map((u, i) => {
    const same = was.updates[next.from + i - was.from]
    return whole(same, u) ? same : u
  })
  return { from: Math.min(was.from, next.from), updates: [...before, ...updates] }
}

/**
 * filled is what the page holds of a turn's updates once it read the turn
 * whole: with those the reads of the turns left out, and whole those they
 * cut. What else that read gives, which may come after a later read of the
 * turns or before it, is for those to say.
 */
export function filled(was: Held, read: Held): Held {
  const before = read.updates.slice(0, Math.max(0, was.from - read.from))
  const updates = was.updates.map((u, i) => {
    const same = read.updates[was.from + i - read.from]
    return whole(same, u) ? same : u
  })
  return { from: Math.min(was.from, read.from), updates: [...before, ...updates] }
}

/**
 * among sets what came into a turn where it came among what its agent wrote,
 * which keeps its order: each before the first text written after it, and
 * what has no time after them all.
 */
export function among<T extends { at?: string }>(texts: readonly T[], others: readonly T[]): T[] {
  const time = (x: T) => (x.at ? Date.parse(x.at) : Number.POSITIVE_INFINITY)
  const left = [...others].sort((a, b) => (time(a) < time(b) ? -1 : time(a) > time(b) ? 1 : 0))
  const all: T[] = []
  for (const text of texts) {
    while (left[0] && text.at && time(left[0]) <= time(text)) all.push(left.shift() as T)
    all.push(text)
  }
  return [...all, ...left]
}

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
