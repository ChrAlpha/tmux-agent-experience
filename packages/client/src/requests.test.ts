import { describe, expect, it } from 'vitest'
import { Failure } from './api'
import { ask, asked, described, quick, shown, unanswerable, whole } from './requests'

describe('requests', () => {
  it('says what a request asks', () => {
    expect(ask({ id: 'r', kind: 'permission', tool: 'Bash' })).toBe('Allow Bash?')
    expect(ask({ id: 'r', kind: 'question' })).toBe('Question')
    expect(ask({ id: 'r', kind: 'plan' })).toBe('Approve the plan?')
    expect(ask({ id: 'r', kind: '' })).toBe('Allow this?')
  })
  it('shows a command, a file or an address, and what the command is for', () => {
    expect(shown({ command: 'go test ./...' })).toBe('go test ./...')
    expect(shown({ command: ['ls', '-la'] })).toBe('ls -la')
    expect(shown({ file_path: '/src/a.go' })).toBe('/src/a.go')
    expect(shown({ other: 1 })).toBeUndefined()
    expect(described({ command: 'x', description: ' Run the tests ' })).toBe('Run the tests')
    expect(described({ command: 'x', description: '  ' })).toBeUndefined()
  })
  it('answers in a list only a short command that is all its input decides', () => {
    expect(whole({ command: 'date', description: 'Print the date' })).toBe('date')
    expect(whole({ command: 'date', timeout: 5 })).toBeUndefined()
    expect(whole({ command: 'x'.repeat(301) })).toBeUndefined()
    expect(whole({ command: 'a\nb\nc\nd\ne' })).toBeUndefined()
  })
  it('takes a tap only for one single-choice question of a few short options', () => {
    const one = { question: 'Pick a color', options: [{ label: 'red' }, { label: 'blue' }] }
    expect(quick({ questions: [one] })).toEqual(one)
    expect(quick({ questions: [one, one] })).toBeUndefined()
    expect(quick({ questions: [{ ...one, multiSelect: true }] })).toBeUndefined()
    expect(quick({ questions: [{ ...one, options: [{ label: 'red' }] }] })).toBeUndefined()
    expect(quick({ questions: [{ ...one, options: [{ label: 'x'.repeat(33) }, { label: 'y' }] }] })).toBeUndefined()
    expect(
      quick({ questions: [{ ...one, options: [{ label: 'red', description: 'the warm one' }, { label: 'blue' }] }] }),
    ).toBeUndefined()
    expect(asked({ questions: [{ nope: 1 }] })).toBeUndefined()
  })
  it('knows when nothing on the computer can carry an answer any more', () => {
    expect(unanswerable(new Failure(409, 'refused:unsupported', 'no answer hook waits'))).toBe(true)
    expect(unanswerable(new Failure(409, 'refused:changed', 'changed'))).toBe(false)
    expect(unanswerable(new Error('x'))).toBe(false)
  })
})
