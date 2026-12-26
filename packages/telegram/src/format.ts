// Telegram HTML formatting, client deep-link generation and strict message
// length bounding (Telegram caps messages at 4096 UTF-16 code units). Every
// dynamic text value is escaped and bounded before HTML tags are wrapped
// around it, so malformed HTML or oversized messages can never be produced.

import type { Request, Session } from './contract.ts'
import type { InlineKeyboardMarkup } from './telegram.ts'
import type { View } from './view.ts'
import { label, paneOf, selectorOf, sessions } from './view.ts'

export const MAX_CARD_LENGTH = 3600
export const MAX_MESSAGE_LENGTH = 3900

export function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// truncate cuts plain text to at most max UTF-16 code units without splitting
// a surrogate pair.
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  let end = Math.max(0, max - 1)
  if (end > 0) {
    const code = s.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end--
  }
  return `${s.slice(0, end)}…`
}

// escapeBounded escapes HTML entities while guaranteeing the resulting HTML
// string is at most maxHtml UTF-16 code units, never splitting an entity or
// surrogate pair.
export function escapeBounded(raw: string, maxHtml: number): { html: string; cut: boolean } {
  if (maxHtml <= 0) return { html: '', cut: raw.length > 0 }
  let out = ''
  let i = 0
  while (i < raw.length) {
    const code = raw.charCodeAt(i)
    const step = code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length ? 2 : 1
    const ch = raw.slice(i, i + step)
    const piece = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch
    const remaining = raw.length - (i + step)
    const limit = remaining > 0 ? maxHtml - 1 : maxHtml
    if (out.length + piece.length > limit) {
      return { html: `${out}…`, cut: true }
    }
    out += piece
    i += step
  }
  return { html: out, cut: false }
}

// clientLink builds a tmag-client deep link matching packages/client/src/route.ts.
// Supports both root URLs (https://box.ts.net) and named-computer prefixes
// (https://box.ts.net/#/mini).
export function clientLink(base: string | undefined, sessionId: string, requestId?: string): string | undefined {
  if (!base) return undefined
  const hashIdx = base.indexOf('#')
  const originPart = (hashIdx === -1 ? base : base.slice(0, hashIdx)).replace(/\/+$/, '')
  const fragPart = hashIdx === -1 ? '' : base.slice(hashIdx + 1).replace(/^\/+|\/+$/g, '')
  const prefix = fragPart ? `${fragPart}/` : ''
  const req = requestId ? `/r/${encodeURIComponent(requestId)}` : ''
  return `${originPart}/#/${prefix}s/${encodeURIComponent(sessionId)}${req}`
}

export function clientMarkup(url: string | undefined): InlineKeyboardMarkup {
  return { inline_keyboard: url ? [[{ text: 'Open in tmag-client', url }]] : [] }
}

function headerLine(view: View, s: Session): string {
  const pane = paneOf(view, s)
  const agent = escapeBounded(s.agent, 48).html
  const name = escapeBounded(label(view, s), 120).html
  const where = pane?.target ? ` (${escapeBounded(pane.target, 80).html})` : ''
  return `<b>${agent} · ${name}</b>${where}`
}

function formatEditExcerpt(input: Record<string, unknown>, budget: number): string | undefined {
  const path = input.file_path
  if (typeof path !== 'string' || !path) return undefined
  const pathHtml = `<code>${escapeBounded(path, 300).html}</code>`
  const split = (v: unknown) => (typeof v === 'string' && v ? v.split('\n') : [])
  const isEdit = typeof input.old_string === 'string' || typeof input.new_string === 'string'
  const lines = isEdit
    ? [...split(input.old_string).map((l) => `- ${l}`), ...split(input.new_string).map((l) => `+ ${l}`)]
    : split(input.content).map((l) => `+ ${l}`)
  if (!lines.length) return pathHtml
  const maxLines = 14
  const shown = lines.slice(0, maxLines).join('\n')
  const more = lines.length > maxLines ? `\n… (+${lines.length - maxLines} more lines)` : ''
  const preBudget = Math.max(120, Math.min(2000, budget - pathHtml.length - 16))
  return `${pathHtml}\n<pre>${escapeBounded(shown + more, preBudget).html}</pre>`
}

function formatPermissionBody(input: Record<string, unknown> | undefined, budget: number): string {
  if (!input) return ''
  const parts: string[] = []
  let left = budget
  if (typeof input.description === 'string' && input.description.trim()) {
    const desc = escapeBounded(input.description.trim(), Math.min(300, left)).html
    parts.push(desc)
    left -= desc.length + 1
  }
  const command = Array.isArray(input.command) ? input.command.join(' ') : input.command
  if (typeof command === 'string' && command.trim()) {
    parts.push(`<pre>${escapeBounded(command.trim(), Math.max(120, Math.min(2000, left - 12))).html}</pre>`)
    return parts.join('\n')
  }
  if (
    typeof input.file_path === 'string' &&
    (typeof input.old_string === 'string' || typeof input.new_string === 'string' || typeof input.content === 'string')
  ) {
    const excerpt = formatEditExcerpt(input, left)
    if (excerpt) parts.push(excerpt)
    return parts.join('\n')
  }
  const target = input.file_path ?? input.path ?? input.url ?? input.pattern
  if (typeof target === 'string' && target.trim()) {
    parts.push(`<code>${escapeBounded(target.trim(), Math.min(500, Math.max(80, left - 14))).html}</code>`)
    return parts.join('\n')
  }
  const fields: string[] = []
  for (const [k, v] of Object.entries(input)) {
    if (fields.length >= 6 || left < 60) break
    if (typeof v !== 'string' || !v.trim()) continue
    const line = `<b>${escapeBounded(k, 48).html}:</b> <code>${escapeBounded(v.trim(), Math.min(240, left - 40)).html}</code>`
    fields.push(line)
    left -= line.length + 1
  }
  if (fields.length) parts.push(fields.join('\n'))
  return parts.join('\n')
}

interface QuestionItem {
  question?: unknown
  options?: unknown
}

function formatQuestionBody(input: Record<string, unknown> | undefined, budget: number): string {
  const qs = Array.isArray(input?.questions) ? (input.questions as QuestionItem[]) : []
  const note = '<i>Answer in tmag-client or tmux.</i>'
  const lines: string[] = []
  let left = budget - note.length - 64
  for (const q of qs.slice(0, 4)) {
    if (left < 40) break
    if (typeof q?.question !== 'string' || !q.question.trim()) continue
    const qLine = escapeBounded(q.question.trim(), Math.min(360, left)).html
    lines.push(qLine)
    left -= qLine.length + 1
    if (Array.isArray(q.options)) {
      for (const opt of q.options.slice(0, 6)) {
        if (left < 24) break
        const lbl = typeof (opt as { label?: unknown })?.label === 'string' ? (opt as { label: string }).label : ''
        if (!lbl) continue
        const optLine = `• ${escapeBounded(lbl, Math.min(160, left - 2)).html}`
        lines.push(optLine)
        left -= optLine.length + 1
      }
    }
  }
  if (qs.length > 4) lines.push(`… (+${qs.length - 4} more questions)`)
  lines.push(note)
  return lines.join('\n')
}

function formatPlanBody(input: Record<string, unknown> | undefined, budget: number): string {
  const plan = typeof input?.plan === 'string' ? input.plan.trim() : ''
  const note = '<i>Review and decide in tmag-client or tmux.</i>'
  const parts: string[] = []
  if (plan) {
    const lineCount = plan.split('\n').filter((l) => l.trim()).length
    const countLine = `<i>${lineCount} line${lineCount === 1 ? '' : 's'}</i>`
    parts.push(countLine)
    const preBudget = Math.max(120, Math.min(2000, budget - note.length - countLine.length - 20))
    parts.push(`<pre>${escapeBounded(plan, preBudget).html}</pre>`)
  }
  parts.push(note)
  return parts.join('\n')
}

export function formatRequestCard(
  view: View,
  s: Session,
  req: Request,
  input: Record<string, unknown> | undefined,
  answerable: boolean,
  readOnlyNote?: string,
): string {
  const lines = [headerLine(view, s)]
  const tail =
    !answerable && req.kind === 'permission'
      ? `<i>${escapeBounded(readOnlyNote ?? 'Cannot answer remotely — decide in tmux.', 160).html}</i>`
      : ''
  const subtitle =
    req.kind === 'question'
      ? 'Asks a question'
      : req.kind === 'plan'
        ? 'Asks to approve a plan'
        : `Permission: <code>${escapeBounded(req.tool || 'Permission', 80).html}</code>`
  lines.push(subtitle)

  const used = lines.join('\n').length + (tail ? tail.length + 2 : 0) + 4
  const budget = Math.max(200, MAX_CARD_LENGTH - used)

  const body =
    req.kind === 'question'
      ? formatQuestionBody(input, budget)
      : req.kind === 'plan'
        ? formatPlanBody(input, budget)
        : formatPermissionBody(input, budget)
  if (body) lines.push('', body)
  if (tail) lines.push('', tail)
  return lines.join('\n')
}

export function formatFinishedMessage(view: View, s: Session, replyText: string): string {
  const failed = s.kind === 'error'
  const lines = [`${headerLine(view, s)} — ${failed ? 'stopped on an error' : 'finished'}`]
  if (failed && s.reason) {
    lines.push(`Reason: <code>${escapeBounded(s.reason.replaceAll('_', ' '), 160).html}</code>`)
  }
  const footer = '<i>Reply to this message to send a follow-up prompt.</i>'
  const trimmed = replyText.trim()
  if (trimmed) {
    const budget = Math.min(2400, MAX_MESSAGE_LENGTH - lines.join('\n').length - footer.length - 40)
    const { html, cut } = escapeBounded(trimmed, budget)
    lines.push('', html)
    if (cut) lines.push('<i>(reply truncated)</i>')
  }
  lines.push('', footer)
  return lines.join('\n')
}

export function formatSessionList(view: View): string {
  const list = sessions(view)
  if (!list.length) return 'No active agent sessions.'
  const footer = '<i>Use /send &lt;id&gt; &lt;prompt&gt; or /stop &lt;id&gt;, or reply to any session message.</i>'
  const lines: string[] = []
  let used = footer.length + 48
  let shown = 0
  for (const s of list) {
    const sel = escapeBounded(selectorOf(view, s), 64).html
    const name = `${escapeBounded(s.agent, 32).html} · ${escapeBounded(label(view, s), 80).html}`
    let state = escapeBounded(s.state, 24).html
    if (s.state === 'blocked') {
      const r = s.requests[0]
      const extra = r ? (r.tool ? `${r.kind}: ${r.tool}` : r.kind) : (s.kind ?? '')
      if (extra) state += ` (${escapeBounded(extra, 64).html})`
    } else if (s.kind) {
      state += ` (${escapeBounded(s.kind, 48).html})`
    }
    const line = `<code>${sel}</code> · <b>${name}</b> — ${state}`
    if (used + line.length + 1 > MAX_MESSAGE_LENGTH) break
    lines.push(line)
    used += line.length + 1
    shown++
  }
  if (shown < list.length) {
    lines.push(`<i>… (+${list.length - shown} more sessions)</i>`)
  }
  lines.push('', footer)
  return lines.join('\n')
}

export function formatHelp(clientUrl: string | undefined): string {
  const lines = [
    '<b>tmag-telegram</b>',
    '',
    '/list — active agent sessions',
    '/send &lt;id&gt; &lt;prompt&gt; — send a prompt to a session',
    '/stop &lt;id&gt; — interrupt a running turn',
    'Reply to any session message — send a follow-up prompt to that session',
    '',
    'Permission cards show Allow / Deny buttons and update automatically if decided in tmux or tmag-client. Complex questions and plans open in tmag-client or tmux.',
  ]
  if (clientUrl) lines.push('', `tmag-client: <code>${escapeBounded(clientUrl, 240).html}</code>`)
  lines.push('', '<i>Note: tool inputs and replies shown here travel through Telegram servers.</i>')
  return lines.join('\n')
}
