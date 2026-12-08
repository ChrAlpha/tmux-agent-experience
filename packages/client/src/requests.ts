// What a session asks the person, as the page reads it: a permission to run
// a tool, a question with options, or a plan to approve; the words that
// decide it; what of it a line shows, and an excerpt of what an edit
// changes; the person's answers to its questions; and when the page can no
// longer answer it.

import { Failure } from './api'
import type { Request } from './contract'

// ask says what a request asks, in a few words.
export const ask = (r: Request) =>
  r.kind === 'question' ? 'Question' : r.kind === 'plan' ? 'Approve the plan?' : `Allow ${r.tool || 'this'}?`

// permission says whether a request asks to run a tool, as one of an older
// tmag, which named no kind, did.
export const permission = (r: Request) => r.kind === 'permission' || !r.kind

/** The words that decide a request: the one thing to do, and the other, which may go with a note. */
export interface Words {
  yes: 'Allow' | 'Submit' | 'Approve'
  no: 'Deny' | 'Decline' | 'Keep planning'
}

// words are what decide a request of its kind: a permission is allowed or
// denied, questions submitted or declined, a plan approved or kept.
export const words = (r: Request): Words =>
  r.kind === 'question'
    ? { yes: 'Submit', no: 'Decline' }
    : r.kind === 'plan'
      ? { yes: 'Approve', no: 'Keep planning' }
      : { yes: 'Allow', no: 'Deny' }

// shown is what a permission request would do, in a line: a command, a
// file or an address, if its input names one.
export function shown(input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined
  const command = Array.isArray(input.command) ? input.command.join(' ') : input.command
  const target = input.file_path ?? input.path ?? input.url ?? input.pattern
  return typeof command === 'string' ? command : typeof target === 'string' ? target : undefined
}

// described is what a permission request says it is for, when its input
// says: Claude Code's Bash takes a description of the command.
export function described(input: Record<string, unknown> | undefined): string | undefined {
  const d = input?.description
  return typeof d === 'string' && d.trim() ? d.trim() : undefined
}

// plan is the plan a request asks to approve, as the agent wrote it.
export function plan(input: Record<string, unknown> | undefined): string | undefined {
  return typeof input?.plan === 'string' ? input.plan : undefined
}

/** What a request is, in the line of the bar that decides it: its kind, and the detail it shows of it. */
export interface Label {
  kind: string
  detail: string
  /** Whether the detail is code, as a command or a path. */
  code: boolean
}

// label is what the bar says of a request: the tool with the command or the
// path it touches; how many questions, and how many have an answer; a plan
// and how long it is.
export function label(r: Request, input: Record<string, unknown> | undefined, answered = 0): Label {
  if (r.kind === 'question') {
    const qs = asked(input)
    if (!qs) return { kind: 'Question', detail: '', code: false }
    if (qs.length === 1) return { kind: 'Question', detail: qs[0]?.question ?? '', code: false }
    return { kind: `${qs.length} questions`, detail: `${answered} answered`, code: false }
  }
  if (r.kind === 'plan') {
    const p = plan(input)
    const n = p ? p.split('\n').filter((l) => l.trim()).length : 0
    return { kind: 'Plan', detail: n ? `${n} line${n === 1 ? '' : 's'}` : '', code: false }
  }
  const what = shown(input)
  return { kind: r.tool || 'Permission', detail: what ?? '', code: !!what }
}

/** A line of what an edit changes: one it takes out, or one it puts in. */
export interface Changed {
  kind: 'removed' | 'added'
  text: string
}

/** What an edit asks to change in a file, as much of it as an excerpt shows. */
export interface Excerpt {
  path: string
  lines: Changed[]
  /** Whether the file is written anew rather than edited. */
  whole: boolean
  /** How many lines the excerpt leaves out. */
  more: number
}

/** How many lines of an edit an excerpt shows. */
const excerptLines = 24

// excerpt is what an edit asks to change, where its input says: the text an
// Edit takes out and what it puts in, or the start of what a Write writes.
export function excerpt(input: Record<string, unknown> | undefined): Excerpt | undefined {
  const path = input?.file_path
  if (typeof path !== 'string') return undefined
  const split = (t: unknown) => (typeof t === 'string' && t ? t.split('\n') : [])
  const edit = typeof input?.old_string === 'string' || typeof input?.new_string === 'string'
  const all: Changed[] = edit
    ? [
        ...split(input?.old_string).map((text) => ({ kind: 'removed' as const, text })),
        ...split(input?.new_string).map((text) => ({ kind: 'added' as const, text })),
      ]
    : split(input?.content).map((text) => ({ kind: 'added' as const, text }))
  if (!all.length) return undefined
  return { path, lines: all.slice(0, excerptLines), whole: !edit, more: Math.max(0, all.length - excerptLines) }
}

// fields are what a request's input says in words, a field at a time, for a
// tool the page knows nothing of: each text field, its first 200 characters.
export function fields(input: Record<string, unknown> | undefined): [string, string][] {
  return Object.entries(input ?? {}).flatMap(([k, v]) =>
    typeof v === 'string' && v.trim() ? [[k, v.length > 200 ? `${v.slice(0, 199)}…` : v] as [string, string]] : [],
  )
}

export interface Question {
  question: string
  header?: string
  multiSelect?: boolean
  options?: { label: string; description?: string }[]
}

// asked is the questions an AskUserQuestion input holds, if it holds any.
export function asked(input: Record<string, unknown> | undefined): Question[] | undefined {
  const qs = input?.questions
  if (!Array.isArray(qs) || !qs.length) return undefined
  return qs.every((q) => typeof q?.question === 'string') ? (qs as Question[]) : undefined
}

/** What the person answered to a question so far: the options picked, and their own words, while they write some. */
export interface Answer {
  picked: readonly string[]
  /** Their own words, Other…; null while they chose none. */
  other: string | null
}

export const unanswered: Answer = { picked: [], other: null }

// pick is an answer once the person chose an option, or Other… (null): of a
// question that takes one, that alone, or none once chosen again; of one
// that takes several, that one too, or no more.
export function pick(q: Question, a: Answer, option: string | null): Answer {
  if (option === null) {
    const other = a.other === null ? '' : null
    return q.multiSelect ? { ...a, other } : { picked: [], other }
  }
  const on = a.picked.includes(option)
  if (q.multiSelect) return { ...a, picked: on ? a.picked.filter((p) => p !== option) : [...a.picked, option] }
  return { picked: on ? [] : [option], other: null }
}

// answerOf is what an answer says: the options picked, then the person's
// own words; empty for none.
export const answerOf = (a: Answer) => [...a.picked, a.other?.trim() ?? ''].filter(Boolean).join(', ')

// answers are what goes to the agent for its questions, by question, once
// every one has an answer: undefined while one has none.
export function answers(qs: readonly Question[], all: readonly Answer[]): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const [i, q] of qs.entries()) {
    const said = answerOf(all[i] ?? unanswered)
    if (!said) return undefined
    out[q.question] = said
  }
  return out
}

// unanswerable says whether tmag said nothing on the computer can carry an
// answer to the request any more: its answer hook gave up, or answering was
// off when it opened. The agent's own dialog still waits, on its screen.
export const unanswerable = (e: unknown) => e instanceof Failure && e.code === 'refused:unsupported'
