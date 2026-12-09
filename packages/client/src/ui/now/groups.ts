import { type Followed, follow, type Glyph } from '../../attention'
import type { Session } from '../../contract'

// How the list arranges what does not wait on the person, below what does,
// which always leads it: by state, by project, by team, or by computer.
// The choice lives as long as the page does, as the page keeps nothing but
// its credentials, drafts and what the person saw.

export type Grouping = 'state' | 'project' | 'team' | 'computer'

/** The ways the list groups, in its menu's order, as the menu names them. */
export const groupings: Readonly<Record<Grouping, string>> = {
  state: 'State',
  project: 'Project',
  team: 'Team',
  computer: 'Computer',
}

/** A session's glyphs that say it works: it turns, it is quiet, or it starts. */
const busy: ReadonlySet<Glyph> = new Set(['working', 'quiet', 'starting'])

// thread sets each session right after the session among rows that started
// it, set in, and after one another, in the order given (attention.follow).
export function thread<E extends { s: Session }>(rows: readonly E[]): Followed<E>[] {
  const at = new Map(rows.map((e, i) => [e, i]))
  return follow(rows, (a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0))
}

// byState parts the sessions that do not wait on the person into those that
// work and those that rest, each in the order given and threaded: a session
// comes right after the one that started it where both are in its part.
export function byState<E extends { s: Session }>(
  rows: readonly E[],
  glyph: (e: E) => Glyph,
): { working: Followed<E>[]; idle: Followed<E>[] } {
  const working: E[] = []
  const idle: E[] = []
  for (const e of rows) (busy.has(glyph(e)) ? working : idle).push(e)
  return { working: thread(working), idle: thread(idle) }
}

// byTeam threads sessions under the session that started them, in the order
// given, across projects: a team is a session and those it started, right
// after it, and after one another, at one depth (thread); a session
// that started none and whose starter is not listed is on its own.
export function byTeam<E extends { s: Session }>(rows: readonly E[]): { teams: Followed<E>[][]; alone: E[] } {
  const runs: Followed<E>[][] = []
  for (const f of thread(rows)) {
    const run = runs[runs.length - 1]
    if (f.inset && run) run.push(f)
    else runs.push([f])
  }
  return {
    teams: runs.filter((r) => r.length > 1),
    alone: runs.flatMap((r) => (r.length > 1 ? [] : r.map((f) => f.e))),
  }
}
