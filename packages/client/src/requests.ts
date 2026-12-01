// What a session asks the person, as the page reads it: a permission to run
// a tool, a question with options, or a plan to approve; what of it a line
// can show whole, and when the page can no longer answer it.

import { Failure } from './api'
import type { Request } from './contract'

// ask says what a request asks, in a few words.
export const ask = (r: Request) =>
  r.kind === 'question' ? 'Question' : r.kind === 'plan' ? 'Approve the plan?' : `Allow ${r.tool || 'this'}?`

// permission says whether a request asks to run a tool, as one of an older
// tmag, which named no kind, did.
export const permission = (r: Request) => r.kind === 'permission' || !r.kind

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

// The fields of a tool's input that change nothing of what its command does.
const told = new Set(['command', 'description'])

// whole is the command a permission request would run, when that command,
// as one string, is all that decides what it does, and short enough to read
// in a list: a person answers there only what they can read there in full.
export function whole(input: Record<string, unknown> | undefined): string | undefined {
  const command = input?.command
  if (typeof command !== 'string' || !command.trim() || Object.keys(input ?? {}).some((k) => !told.has(k)))
    return undefined
  return command.length <= 300 && command.split('\n').length <= 4 ? command : undefined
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

// quick is the one question a list may answer with a tap: alone, with one
// option to pick among two to four short ones that carry no description,
// since a tap there sends the answer and the list shows no more than the
// labels.
export function quick(input: Record<string, unknown> | undefined): Question | undefined {
  const qs = asked(input)
  const q = qs?.length === 1 ? qs[0] : undefined
  const options = q?.options ?? []
  if (!q || q.multiSelect || options.length < 2 || options.length > 4) return undefined
  return options.every(
    (o) => typeof o.label === 'string' && o.label.trim() && o.label.length <= 32 && !o.description?.trim(),
  )
    ? q
    : undefined
}

// unanswerable says whether tmag said nothing on the computer can carry an
// answer to the request any more: its answer hook gave up, or answering was
// off when it opened. The agent's own dialog still waits, on its screen.
export const unanswerable = (e: unknown) => e instanceof Failure && e.code === 'refused:unsupported'
