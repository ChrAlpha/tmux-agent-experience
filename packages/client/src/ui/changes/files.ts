// What a list of changes says of each file, in a letter and in words, and
// how a line of its patch is laid out: what the page draws, apart from how
// it reads them.

import type { Base, Changed } from '../../contract'

/** How a file changed: the kind its letter is drawn as, and the word assistive technology reads. */
export interface How {
  kind: 'added' | 'modified' | 'deleted' | 'unmerged' | 'same' | 'untracked'
  word: string
}

// How a file changed, by the letter that says it: added, modified, deleted,
// of another type, left unresolved by a merge, nothing of it left since the
// base, or not known to git.
const hows: Record<string, How> = {
  A: { kind: 'added', word: 'new' },
  M: { kind: 'modified', word: 'modified' },
  D: { kind: 'deleted', word: 'deleted' },
  T: { kind: 'modified', word: 'changed type' },
  U: { kind: 'unmerged', word: 'unmerged' },
  '=': { kind: 'same', word: 'no change left' },
  '?': { kind: 'untracked', word: 'untracked' },
}

/** How the file a letter names changed. */
export const howOf = (letter: string): How => hows[letter] ?? { kind: 'modified', word: 'modified' }

// unmerged says whether git's two status letters are of a file a merge left
// unresolved.
const unmerged = (status: string) => status.includes('U') || status === 'AA' || status === 'DD'

/**
 * How a file changed, in one letter: since the base, where there is one, =
 * when nothing of it is left; else as its two status letters against HEAD
 * say, ? for a file git does not know, U for one a merge left unresolved.
 */
export function letter(f: Changed, base: Base | undefined): string {
  if (base) return f.since || '='
  if (f.status.includes('?')) return '?'
  if (unmerged(f.status)) return 'U'
  return [...'ADT'].find((l) => f.status.includes(l)) ?? 'M'
}

/**
 * What HEAD has not committed of a file compared with a base: a file git
 * does not know, one a merge left unresolved, and, once HEAD made commits
 * since the base, any other with changes of its own.
 */
export function tag(f: Changed, base: Base | undefined): string {
  if (!base) return ''
  if (f.status === '??') return 'untracked'
  if (unmerged(f.status)) return 'unmerged'
  return base.commits.length && f.status.trim() ? 'uncommitted' : ''
}

/** Why a file's patch shows no line: nothing of it differs from the base now, it is binary, or it is, or was, empty. */
export function nothing(f: Changed, base: Base | undefined): string {
  if (base && !f.since) return `Nothing of it differs from ${base.ref} now.`
  if (f.binary) return 'tmag shows no lines of a binary file.'
  const by = letter(f, base)
  if (by === 'A' || by === '?') return 'It is empty.'
  if (by === 'D') return 'It was empty.'
  return 'No line of it changed.'
}

/** The lines a list's files added and removed, all told. */
export const totals = (files: readonly Changed[]) =>
  files.reduce((t, f) => ({ added: t.added + (f.added ?? 0), removed: t.removed + (f.removed ?? 0) }), {
    added: 0,
    removed: 0,
  })

/** A path's directory, with its slash, and its name. */
export function split(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf('/') + 1
  return { dir: path.slice(0, cut), name: path.slice(cut) }
}

/**
 * The language a file's lines are coloured as: its extension, else its
 * name, as a Makefile or a Dockerfile is named, in lower case; one the page
 * does not know leaves them plain.
 */
export function lang(path: string): string {
  const { name } = split(path)
  const dot = name.lastIndexOf('.')
  return (dot > 0 ? name.slice(dot + 1) : name).toLowerCase()
}

/**
 * A line as it shows: each tab the spaces that take it to the next of every
 * four columns. A tab would stop counting from the edge of the line's box,
 * which its hanging indent moves away from where it begins.
 */
export function spaced(text: string): string {
  if (!text.includes('\t')) return text
  let out = ''
  let column = 0
  for (const ch of text) {
    const n = ch === '\t' ? 4 - (column % 4) : 1
    out += ch === '\t' ? ' '.repeat(n) : ch
    column += n
  }
  return out
}

/** How far a line's continuations hang in, from its own indentation, up to a dozen columns: what it shows of it spaced. */
export const hang = (shown: string) => Math.min(shown.length - shown.replace(/^ +/, '').length, 12)
