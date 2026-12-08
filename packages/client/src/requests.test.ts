import { describe, expect, it } from 'vitest'
import { Failure } from './api'
import {
  answerOf,
  answers,
  ask,
  asked,
  described,
  excerpt,
  fields,
  label,
  pick,
  plan,
  shown,
  unanswerable,
  unanswered,
  words,
} from './requests'

describe('requests', () => {
  it('says what a request asks', () => {
    expect(ask({ id: 'r', kind: 'permission', tool: 'Bash' })).toBe('Allow Bash?')
    expect(ask({ id: 'r', kind: 'question' })).toBe('Question')
    expect(ask({ id: 'r', kind: 'plan' })).toBe('Approve the plan?')
    expect(ask({ id: 'r', kind: '' })).toBe('Allow this?')
  })
  it('decides each kind in its own words', () => {
    expect(words({ id: 'r', kind: 'permission', tool: 'Bash' })).toEqual({ yes: 'Allow', no: 'Deny' })
    expect(words({ id: 'r', kind: '' })).toEqual({ yes: 'Allow', no: 'Deny' })
    expect(words({ id: 'r', kind: 'question' })).toEqual({ yes: 'Submit', no: 'Decline' })
    expect(words({ id: 'r', kind: 'plan' })).toEqual({ yes: 'Approve', no: 'Keep planning' })
  })
  it('shows a command, a file or an address, and what the command is for', () => {
    expect(shown({ command: 'go test ./...' })).toBe('go test ./...')
    expect(shown({ command: ['ls', '-la'] })).toBe('ls -la')
    expect(shown({ file_path: '/src/a.go' })).toBe('/src/a.go')
    expect(shown({ other: 1 })).toBeUndefined()
    expect(described({ command: 'x', description: ' Run the tests ' })).toBe('Run the tests')
    expect(described({ command: 'x', description: '  ' })).toBeUndefined()
    expect(plan({ plan: '# Fix it' })).toBe('# Fix it')
    expect(plan({ plan: 3 })).toBeUndefined()
  })
  // The bar's line: what a permission runs or touches, how many questions
  // have an answer, how long a plan is; only what the input says.
  it("says in the bar's line what it decides", () => {
    const bash = { id: 'r', kind: 'permission', tool: 'Bash' }
    expect(label(bash, { command: 'date' })).toEqual({ kind: 'Bash', detail: 'date', code: true })
    expect(label(bash, undefined)).toEqual({ kind: 'Bash', detail: '', code: false })
    expect(label({ id: 'r', kind: '' }, { url: 'https://x' })).toEqual({
      kind: 'Permission',
      detail: 'https://x',
      code: true,
    })
    const q = { id: 'r', kind: 'question' }
    const one = { question: 'Pick a color', options: [{ label: 'red' }] }
    expect(label(q, { questions: [one] })).toEqual({ kind: 'Question', detail: 'Pick a color', code: false })
    expect(label(q, { questions: [one, one] }, 1)).toEqual({ kind: '2 questions', detail: '1 answered', code: false })
    expect(label(q, undefined)).toEqual({ kind: 'Question', detail: '', code: false })
    const p = { id: 'r', kind: 'plan' }
    expect(label(p, { plan: '# Fix\n\n1. a\n2. b' })).toEqual({ kind: 'Plan', detail: '3 lines', code: false })
    expect(label(p, {})).toEqual({ kind: 'Plan', detail: '', code: false })
  })
  it('shows an excerpt of what an edit takes out and puts in, or of what a write writes', () => {
    expect(excerpt({ file_path: '/a.go', old_string: 'a\nb', new_string: 'c' })).toEqual({
      path: '/a.go',
      lines: [
        { kind: 'removed', text: 'a' },
        { kind: 'removed', text: 'b' },
        { kind: 'added', text: 'c' },
      ],
      whole: false,
      more: 0,
    })
    const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
    const written = excerpt({ file_path: '/b.go', content: long })
    expect(written?.whole).toBe(true)
    expect(written?.lines).toHaveLength(24)
    expect(written?.lines[23]).toEqual({ kind: 'added', text: 'line 23' })
    expect(written?.more).toBe(6)
    expect(excerpt({ file_path: '/c.go' })).toBeUndefined()
    expect(excerpt({ command: 'date' })).toBeUndefined()
  })
  it("says a tool's input in words, a text field at a time", () => {
    expect(fields({ url: 'https://x', prompt: 'y'.repeat(300), n: 3, blank: ' ' })).toEqual([
      ['url', 'https://x'],
      ['prompt', `${'y'.repeat(199)}…`],
    ])
  })
  it('knows when nothing on the computer can carry an answer any more', () => {
    expect(unanswerable(new Failure(409, 'refused:unsupported', 'no answer hook waits'))).toBe(true)
    expect(unanswerable(new Failure(409, 'refused:changed', 'changed'))).toBe(false)
    expect(unanswerable(new Error('x'))).toBe(false)
  })
})

describe('answers', () => {
  const color = { question: 'Pick a color', options: [{ label: 'red' }, { label: 'blue' }] }
  const many = { question: 'Where', multiSelect: true, options: [{ label: 'staging' }, { label: 'canary' }] }

  it('reads only questions as AskUserQuestion writes them', () => {
    expect(asked({ questions: [color] })).toEqual([color])
    expect(asked({ questions: [{ nope: 1 }] })).toBeUndefined()
    expect(asked({ questions: [] })).toBeUndefined()
  })
  // One option of a question that takes one, Other… in its place; any of
  // one that takes several, Other… beside them; a choice made again undoes it.
  it('picks as each question takes', () => {
    let a = pick(color, unanswered, 'red')
    expect(a).toEqual({ picked: ['red'], other: null })
    a = pick(color, a, 'blue')
    expect(a).toEqual({ picked: ['blue'], other: null })
    a = pick(color, a, null)
    expect(a).toEqual({ picked: [], other: '' })
    expect(pick(color, a, null)).toEqual({ picked: [], other: null })
    expect(pick(color, { picked: ['red'], other: null }, 'red')).toEqual({ picked: [], other: null })
    let b = pick(many, unanswered, 'staging')
    b = pick(many, b, 'canary')
    b = pick(many, b, null)
    expect(b).toEqual({ picked: ['staging', 'canary'], other: '' })
    expect(pick(many, b, 'staging')).toEqual({ picked: ['canary'], other: '' })
  })
  // Every question needs an answer: options picked, words written, or both.
  it('answers once every question has one', () => {
    expect(answerOf({ picked: ['staging'], other: ' and prod ' })).toBe('staging, and prod')
    expect(answerOf({ picked: [], other: '  ' })).toBe('')
    expect(answers([color, many], [{ picked: ['red'], other: null }, unanswered])).toBeUndefined()
    expect(
      answers(
        [color, many],
        [
          { picked: [], other: ' teal ' },
          { picked: ['canary'], other: null },
        ],
      ),
    ).toEqual({
      'Pick a color': 'teal',
      Where: 'canary',
    })
  })
})
