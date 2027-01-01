// What a session asks the person, as the page reads it: a permission to run
// a tool, a question with options, or a plan to approve; the words that
// decide it, and whether what it asks is read, so that it may be allowed;
// what of it a line shows, an excerpt of what an edit changes, and what
// neither says; the person's answers to its questions; and when the page can
// no longer answer it.

import { Failure } from './api'
import type { Request } from './contract'

// ask says what a request asks, in a few words.
export const ask = (r: Request) =>
  r.kind === 'question' ? 'Question' : r.kind === 'plan' ? 'Approve the plan?' : `Allow ${r.tool || 'this'}?`

// permission says whether a request asks to run a tool.
export const permission = (r: Request) => r.kind === 'permission'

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

// quoted is an argument of a command as a shell reads it back as one: as it
// is where it holds only safe plain characters, else in single quotes, as
// one that is empty, or holds a space, a quote or what a shell would act on.
const quoted = (arg: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)

// primary is the field of an input that says what it would do, and what it
// says: its command, each argument of one given as a list kept apart, else
// the first it has of a file, a path, an address and a pattern.
function primary(input: Record<string, unknown> | undefined): [key: string, text: string] | undefined {
  if (!input) return undefined
  const { command } = input
  if (typeof command === 'string') return ['command', command]
  if (Array.isArray(command))
    return ['command', command.map((a) => quoted(typeof a === 'string' ? a : JSON.stringify(a))).join(' ')]
  const key = ['file_path', 'path', 'url', 'pattern'].find((k) => input[k] !== undefined && input[k] !== null)
  const target = key && input[key]
  return key && typeof target === 'string' ? [key, target] : undefined
}

// shown is what a permission request would do, in a line: a command, a
// file or an address, if its input names one.
export const shown = (input: Record<string, unknown> | undefined): string | undefined => primary(input)?.[1]

// described is what a permission request says it is for, when its input
// says: Claude Code's Bash takes a description of the command.
export function described(input: Record<string, unknown> | undefined): string | undefined {
  const d = input?.description
  return typeof d === 'string' && d.trim() ? d.trim() : undefined
}

// plan is the plan a request asks to approve, as the agent wrote it.
export function plan(input: Record<string, unknown> | undefined): string | undefined {
  return typeof input?.plan === 'string' && input.plan.trim() ? input.plan : undefined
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

// clip is a field's first 200 characters.
const clip = (text: string) => (text.length > 200 ? `${text.slice(0, 199)}…` : text)

// fields are what a request's input says in words, a field at a time, for a
// tool the page knows nothing of: each text field, its first 200 characters.
export function fields(input: Record<string, unknown> | undefined): [string, string][] {
  return Object.entries(input ?? {}).flatMap(([k, v]) =>
    typeof v === 'string' && v.trim() ? [[k, clip(v)] as [string, string]] : [],
  )
}

// extras are the fields of a permission request's input that what shows of
// it leaves out, each in a line: how a command runs, as outside its sandbox,
// decides as much as what it runs. What shows is what it is for, with the
// excerpt of an edit or write, else what it would do, else its text fields.
export function extras(input: Record<string, unknown> | undefined): [string, string][] {
  if (!input) return []
  const said = new Set<string>()
  if (described(input)) said.add('description')
  const ex = excerpt(input)
  const main = primary(input)
  if (ex) {
    said.add('file_path')
    if (ex.whole) said.add('content')
    else {
      if (typeof input.old_string === 'string' && input.old_string) said.add('old_string')
      if (typeof input.new_string === 'string' && input.new_string) said.add('new_string')
    }
  } else if (main?.[1]) said.add(main[0])
  else for (const [k] of fields(input)) said.add(k)
  return Object.entries(input).flatMap(([k, v]) => {
    if (said.has(k) || v === undefined) return []
    const text =
      typeof v === 'string' ? (!v.trim() || v !== v.trim() ? JSON.stringify(v) : v) : (JSON.stringify(v) ?? '')
    return text ? [[k, clip(text)] as [string, string]] : []
  })
}

// risky says whether an extra field of a permission request is one to weigh
// before the rest: a protective setting turned off (such as sandbox: false),
// a setting that loosens or bypasses protections unless it is off, or any
// other enabled boolean flag.
const protects = /^(?:sandbox|sandboxed|readonly|read_only|safe|verify|confirm)$/i
const loosens = /danger|bypass|disable|force|root|sudo|allow|skip|privilege|unsafe|unrestricted/i
export function risky(key: string, value: unknown): boolean {
  if (protects.test(key)) return value === false || value === 'none' || value === 'off' || value === 'disabled'
  if (loosens.test(key)) return value !== false && value !== 0 && value !== 'false' && value !== 'off'
  return value === true
}

export interface Question {
  question: string
  header?: string
  multiSelect?: boolean
  options?: { label: string; description?: string }[]
}

// asked is the questions an AskUserQuestion input holds, if it holds valid,
// uniquely named questions whose options, where given, each carry a label.
export function asked(input: Record<string, unknown> | undefined): Question[] | undefined {
  const qs = input?.questions
  if (!Array.isArray(qs) || !qs.length) return undefined
  const titles = new Set<string>()
  for (const q of qs) {
    if (!q || typeof q !== 'object') return undefined
    const question = (q as { question?: unknown }).question
    if (typeof question !== 'string' || !question.trim() || titles.has(question)) return undefined
    titles.add(question)
    const header = (q as { header?: unknown }).header
    if (header !== undefined && typeof header !== 'string') return undefined
    const multi = (q as { multiSelect?: unknown }).multiSelect
    if (multi !== undefined && typeof multi !== 'boolean') return undefined
    const opts = (q as { options?: unknown }).options
    if (opts !== undefined) {
      if (!Array.isArray(opts)) return undefined
      const labels = new Set<string>()
      for (const o of opts) {
        if (!o || typeof o !== 'object') return undefined
        const lbl = (o as { label?: unknown }).label
        if (typeof lbl !== 'string' || !lbl.trim() || labels.has(lbl)) return undefined
        labels.add(lbl)
        const desc = (o as { description?: unknown }).description
        if (desc !== undefined && typeof desc !== 'string') return undefined
      }
    }
  }
  return qs as Question[]
}

// ready says whether what a request asks is read, so that the person may
// allow it: its input, with the plan or the questions of one that asks
// those. One whose last read failed is not, whatever an earlier read gave.
// Refusing it needs none of it.
export function ready(r: Request, doc: { value?: { input?: Record<string, unknown> }; error?: unknown }): boolean {
  const input = doc.value?.input
  if (doc.error || !input) return false
  return r.kind === 'plan' ? !!plan(input) : r.kind === 'question' ? !!asked(input) : true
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
