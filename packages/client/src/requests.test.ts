import { describe, expect, it } from 'vitest'
import { Failure } from './api'
import {
  answerOf,
  answers,
  ask,
  asked,
  described,
  excerpt,
  extras,
  fields,
  label,
  pick,
  plan,
  ready,
  risky,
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
  // A command given as a list reads back as the arguments it runs with.
  it('keeps the arguments of a command apart', () => {
    expect(shown({ command: ['ls', '-la', '/foo/bar', 'a=b', './...', 'v1.2+3'] })).toBe(
      'ls -la /foo/bar a=b ./... v1.2+3',
    )
    expect(shown({ command: ['bash', '-lc', 'cd x && ls'] })).toBe("bash -lc 'cd x && ls'")
    expect(shown({ command: ['rm', 'a b', 'c\td', 'e\nf'] })).toBe("rm 'a b' 'c\td' 'e\nf'")
    expect(shown({ command: ['echo', "it's", 'say "hi"', "'"] })).toBe(`echo 'it'\\''s' 'say "hi"' ''\\'''`)
    expect(shown({ command: ['git', 'commit', '-m', ''] })).toBe("git commit -m ''")
    expect(shown({ command: [''] })).toBe("''")
    // What a shell would act on is the argument's own here, including comments, tilde and braces.
    expect(shown({ command: ['echo', 'a;b', '$(id)', '>', '*.go', 'x|y', '\\', '#tag', '~', '{a,b}'] })).toBe(
      "echo 'a;b' '$(id)' '>' '*.go' 'x|y' '\\' '#tag' '~' '{a,b}'",
    )
    expect(shown({ command: ['sleep', 5] })).toBe('sleep 5')
    // One given as a line is the agent's own, as it wrote it.
    expect(shown({ command: 'echo "a  b" | wc' })).toBe('echo "a  b" | wc')
  })
  it('shows the command first, then a file, a path, an address and a pattern', () => {
    const all = { pattern: 'p', url: 'u', path: 'd', file_path: 'f', command: 'c' }
    expect(shown(all)).toBe('c')
    expect(shown({ ...all, command: undefined })).toBe('f')
    expect(shown({ ...all, command: null, file_path: null })).toBe('d')
    expect(shown({ pattern: 'p', url: 'u' })).toBe('u')
    expect(shown({ pattern: 'p' })).toBe('p')
    expect(shown({ command: [] })).toBe('')
    expect(shown(undefined)).toBeUndefined()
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
    const two = { question: 'Pick a size', options: [{ label: 'small' }] }
    expect(label(q, { questions: [one] })).toEqual({ kind: 'Question', detail: 'Pick a color', code: false })
    expect(label(q, { questions: [one, two] }, 1)).toEqual({ kind: '2 questions', detail: '1 answered', code: false })
    expect(label(q, undefined)).toEqual({ kind: 'Question', detail: '', code: false })
    const p = { id: 'r', kind: 'plan' }
    expect(label(p, { plan: '# Fix\n\n1. a\n2. b' })).toEqual({ kind: 'Plan', detail: '3 lines', code: false })
    expect(label(p, { plan: '   \n\t ' })).toEqual({ kind: 'Plan', detail: '', code: false })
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
  it('says what a command runs with beside it', () => {
    expect(extras({ command: 'rm -rf dist', dangerouslyDisableSandbox: true, timeout: 60000 })).toEqual([
      ['dangerouslyDisableSandbox', 'true'],
      ['timeout', '60000'],
    ])
    // What is off, zero, null, blank or padded is shown explicitly too.
    expect(
      extras({
        command: ['ls', '-la'],
        description: 'List them',
        sandbox: false,
        retries: 0,
        cwd: ' /src ',
        blank: '  ',
        none: null,
        unset: undefined,
      }),
    ).toEqual([
      ['sandbox', 'false'],
      ['retries', '0'],
      ['cwd', '" /src "'],
      ['blank', '"  "'],
      ['none', 'null'],
    ])
    // Only the field the line shows is left out, and a description only where it says something.
    expect(extras({ command: 'cat', file_path: '/a', path: '/b', description: 3 })).toEqual([
      ['file_path', '/a'],
      ['path', '/b'],
      ['description', '3'],
    ])
    expect(extras({ file_path: '/a', offset: 10 })).toEqual([['offset', '10']])
    expect(extras({ command: 'date' })).toEqual([])
  })
  it('says what an edit or a write does beside its excerpt', () => {
    const edit = { file_path: '/a.go', old_string: 'a', new_string: 'b' }
    expect(extras({ ...edit, replace_all: true })).toEqual([['replace_all', 'true']])
    expect(extras({ ...edit, replace_all: false, command: 'gofmt' })).toEqual([
      ['replace_all', 'false'],
      ['command', 'gofmt'],
    ])
    // An edit excerpt ignores content, and non-string edit sides stay visible.
    expect(extras({ ...edit, content: 'extra payload' })).toEqual([['content', 'extra payload']])
    expect(extras({ file_path: '/a.go', old_string: 'a', new_string: null })).toEqual([['new_string', 'null']])
    expect(extras({ file_path: '/a.go', old_string: 'a', new_string: { flag: true } })).toEqual([
      ['new_string', '{"flag":true}'],
    ])
    expect(extras({ file_path: '/b.go', content: 'package b', mode: 493 })).toEqual([['mode', '493']])
    // With nothing to excerpt, its path is the line, and blank content stays explicit.
    expect(extras({ file_path: '/b.go', content: '', mode: 493 })).toEqual([
      ['content', '""'],
      ['mode', '493'],
    ])
  })
  it('says the fields of an unknown tool that its words leave out', () => {
    const input = {
      prompt: 'Fix it',
      sandbox: false,
      n: 3,
      options: { deep: [1, 'two\nlines'] },
      list: [],
      blank: ' ',
    }
    expect(fields(input)).toEqual([['prompt', 'Fix it']])
    expect(extras(input)).toEqual([
      ['sandbox', 'false'],
      ['n', '3'],
      ['options', '{"deep":[1,"two\\nlines"]}'],
      ['list', '[]'],
      ['blank', '" "'],
    ])
    // A command that says nothing is no line: its text fields show, and blank command stays visible.
    expect(extras({ command: '', prompt: 'x', force: true })).toEqual([
      ['command', '""'],
      ['force', 'true'],
    ])
    expect(extras({})).toEqual([])
    expect(extras(undefined)).toEqual([])
  })
  it('cuts a long field at 200 characters', () => {
    const [text, list] = extras({ command: 'x', text: 'y'.repeat(300), list: Array(200).fill(1) })
    expect(text).toEqual(['text', `${'y'.repeat(199)}…`])
    expect(list?.[1]).toHaveLength(200)
    expect(list?.[1]).toMatch(/^\[1,1,.*…$/)
    expect(extras({ command: 'x', text: 'y'.repeat(200) })).toEqual([['text', 'y'.repeat(200)]])
  })
  // What is allowed is what was read: nothing while it is on its way, nor
  // once a read of it failed, whatever one before it gave.
  it('is ready to be allowed once what it asks is read', () => {
    const inputs = {
      permission: { command: 'date' },
      '': { n: 1 },
      plan: { plan: '# Fix it' },
      question: { questions: [{ question: 'Pick a color' }] },
    }
    for (const [kind, input] of Object.entries(inputs)) {
      const r = { id: 'r', kind }
      expect(ready(r, {}), `${kind} on its way`).toBe(false)
      expect(ready(r, { value: {} }), `${kind} without input`).toBe(false)
      expect(ready(r, { value: { input } }), `${kind} read`).toBe(true)
      expect(ready(r, { error: new Error('x') }), `${kind} not read`).toBe(false)
      expect(ready(r, { value: { input }, error: new Error('x') }), `${kind} not read again`).toBe(false)
    }
    expect(ready({ id: 'r', kind: 'permission' }, { value: { input: {} } })).toBe(true)
    // A plan or questions that do not read as such are not what was asked.
    expect(ready({ id: 'r', kind: 'plan' }, { value: { input: { plan: '' } } })).toBe(false)
    expect(ready({ id: 'r', kind: 'plan' }, { value: { input: { plan: '  \n\t ' } } })).toBe(false)
    expect(ready({ id: 'r', kind: 'plan' }, { value: { input: { text: 'x' } } })).toBe(false)
    expect(ready({ id: 'r', kind: 'question' }, { value: { input: { questions: [] } } })).toBe(false)
    expect(ready({ id: 'r', kind: 'question' }, { value: { input: { questions: [{ nope: 1 }] } } })).toBe(false)
    expect(ready({ id: 'r', kind: 'question' }, { value: { input: { questions: [{ question: '   ' }] } } })).toBe(false)
    expect(
      ready({ id: 'r', kind: 'question' }, { value: { input: { questions: [{ question: 'Q' }, { question: 'Q' }] } } }),
    ).toBe(false)
    expect(
      ready({ id: 'r', kind: 'question' }, { value: { input: { questions: [{ question: 'Q', options: {} }] } } }),
    ).toBe(false)
    expect(
      ready(
        { id: 'r', kind: 'question' },
        { value: { input: { questions: [{ question: 'Q', options: [{ label: '' }] }] } } },
      ),
    ).toBe(false)
    expect(
      ready(
        { id: 'r', kind: 'question' },
        { value: { input: { questions: [{ question: 'Q', multiSelect: 'false' }] } } },
      ),
    ).toBe(false)
    expect(
      ready(
        { id: 'r', kind: 'question' },
        { value: { input: { questions: [{ question: 'Q', options: [{ label: 'a' }, { label: 'a' }] }] } } },
      ),
    ).toBe(false)
  })
  it('flags protective settings turned off and risky overrides, not safe defaults', () => {
    expect(risky('dangerouslyDisableSandbox', true)).toBe(true)
    expect(risky('dangerouslyDisableSandbox', false)).toBe(false)
    expect(risky('sandbox', false)).toBe(true)
    expect(risky('sandbox', 'none')).toBe(true)
    expect(risky('sandbox', true)).toBe(false)
    expect(risky('sandbox', 'workspace-write')).toBe(false)
    expect(risky('readonly', false)).toBe(true)
    expect(risky('readonly', true)).toBe(false)
    expect(risky('force', true)).toBe(true)
    expect(risky('force', false)).toBe(false)
    expect(risky('timeout', 120000)).toBe(false)
    expect(risky('run_in_background', true)).toBe(true)
    expect(risky('run_in_background', false)).toBe(false)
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
