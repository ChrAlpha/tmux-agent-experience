import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { along, apple, chorded, type Press, pressed, type Typed, typing } from './keys'

// What is open on the page, as the selector the guard asks of the document finds it.
let shown: string[] = []

beforeEach(() => {
  shown = []
  vi.stubGlobal('document', {
    querySelector: (selector: string) => (selector.split(', ').some((s) => shown.includes(s)) ? {} : null),
  })
})
afterEach(() => vi.unstubAllGlobals())

// on is an element the person pressed a key on, which is inside what the selectors it is in name.
const on = (...within: string[]) => ({
  closest: (selector: string) => (selector.split(', ').some((s) => within.includes(s)) ? {} : null),
})

const press = (key: string, extra: Partial<Press> = {}): Press => ({
  key,
  repeat: false,
  defaultPrevented: false,
  isComposing: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target: on() as unknown as EventTarget,
  ...extra,
})

describe('pressed', () => {
  it("gives the page a plain key pressed on what is no field, as the browser's own keys are not", () => {
    expect(pressed(press('n'))).toBe('n')
    expect(pressed(press('/'))).toBe('/')
    expect(pressed(press('2'))).toBe('2')
    // On the page itself, as a press with nothing focused is.
    expect(pressed(press('j', { target: null }))).toBe('j')
  })

  it('leaves a press with a modifier to the browser and the system', () => {
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey'] as const)
      expect(pressed(press('n', { [modifier]: true }))).toBeUndefined()
  })

  it('acts once for a held key, but steps on along a list', () => {
    expect(pressed(press('n', { repeat: true }))).toBeUndefined()
    expect(pressed(press('1', { repeat: true }))).toBeUndefined()
    expect(pressed(press('j', { repeat: true }))).toBe('j')
    expect(pressed(press('k', { repeat: true }))).toBe('k')
  })

  it('leaves a press something else took, or one that composes a character', () => {
    expect(pressed(press('g', { defaultPrevented: true }))).toBeUndefined()
    expect(pressed(press('n', { isComposing: true }))).toBeUndefined()
  })

  it("leaves every key to what the person types in, a pane's screen among them", () => {
    for (const field of [
      'input',
      'textarea',
      'select',
      '[contenteditable]:not([contenteditable="false"])',
      '.terminal',
    ])
      expect(pressed(press('j', { target: on(field) as unknown as EventTarget })), field).toBeUndefined()
  })

  it('hears nothing while a popover or a sheet is open, which hear keys of their own', () => {
    shown = [':popover-open']
    expect(pressed(press('j'))).toBeUndefined()
    shown = ['[role=dialog]:not([popover])']
    expect(pressed(press('n'))).toBeUndefined()
  })
})

describe('chorded', () => {
  // The key that holds a chord on the keyboard the tests run with.
  const held = apple ? { metaKey: true } : { ctrlKey: true }
  const chord = (key: string, extra: Partial<Press> & { shiftKey?: boolean } = {}) =>
    chorded({ ...press(key, { ...held, ...extra }), shiftKey: extra.shiftKey ?? false })

  it('hears Enter and Backspace, with Shift or not, under the key that holds chords', () => {
    expect(chord('Enter')).toBe('mod+Enter')
    expect(chord('Backspace')).toBe('mod+Backspace')
    expect(chord('Backspace', { shiftKey: true })).toBe('mod+shift+Backspace')
    expect(chord('Enter', { shiftKey: true })).toBeUndefined()
    expect(chord('a')).toBeUndefined()
  })

  it('decides once for a held chord, so the next request is not decided with it', () => {
    expect(chord('Enter', { repeat: true })).toBeUndefined()
    expect(chord('Backspace', { repeat: true })).toBeUndefined()
  })

  it('hears no chord without its key, or with the other one or Alt', () => {
    expect(chorded({ ...press('Enter'), shiftKey: false })).toBeUndefined()
    expect(chord('Enter', { ctrlKey: true, metaKey: true })).toBeUndefined()
    expect(chord('Enter', { altKey: true })).toBeUndefined()
  })

  it('allows from a field, and leaves Backspace to it, where it edits the text', () => {
    const field = on('textarea') as unknown as EventTarget
    expect(chord('Enter', { target: field })).toBe('mod+Enter')
    expect(chord('Backspace', { target: field })).toBeUndefined()
  })

  it('leaves chords to a screen that has the keyboard, and hears none while a sheet is open', () => {
    expect(chord('Enter', { target: on('.terminal') as unknown as EventTarget })).toBeUndefined()
    shown = ['[role=dialog]:not([popover])']
    expect(chord('Enter')).toBeUndefined()
  })
})

describe('along', () => {
  it('goes from nowhere to the first going down, and to the last going up', () => {
    expect(along(4, -1, 1)).toBe(0)
    expect(along(4, -1, -1)).toBe(3)
  })

  it('steps one row, and no further than either end', () => {
    expect(along(4, 1, 1)).toBe(2)
    expect(along(4, 1, -1)).toBe(0)
    expect(along(4, 3, 1)).toBe(3)
    expect(along(4, 0, -1)).toBe(0)
  })

  it('goes nowhere in a list of none', () => {
    expect(along(0, -1, 1)).toBe(-1)
  })
})

describe('typing', () => {
  // A computer that lists every key tmag types, and one that lists only some.
  const named = ['Enter', 'Escape', 'Tab', 'BTab', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PPage', 'NPage']
  named.push('Space', 'BSpace', 'DC', 'C-c', 'C-d', 'C-a', 'C-e', 'C-u', 'C-w', 'C-l')
  named.push('S-Left', 'S-Right')
  const all = (key: string) => named.includes(key) || /^[!-~]$/.test(key)
  const some = (key: string) => ['Enter', 'Escape', 'C-c', 'y'].includes(key)

  const key = (k: string, extra: Partial<Typed> = {}): Typed => ({
    key: k,
    code: '',
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...extra,
  })

  it('types the keys a keyboard names by the names tmux gives them', () => {
    const names: [string, string][] = [
      ['Enter', 'Enter'],
      ['Escape', 'Escape'],
      ['Tab', 'Tab'],
      ['ArrowUp', 'Up'],
      ['ArrowDown', 'Down'],
      ['ArrowLeft', 'Left'],
      ['ArrowRight', 'Right'],
      ['Home', 'Home'],
      ['End', 'End'],
      ['PageUp', 'PPage'],
      ['PageDown', 'NPage'],
      ['Backspace', 'BSpace'],
      ['Delete', 'DC'],
      [' ', 'Space'],
    ]
    for (const [k, name] of names) expect(typing(key(k), all, '', false), k).toEqual({ key: name })
    expect(typing(key('Tab', { shiftKey: true }), all, '', false)).toEqual({ key: 'BTab' })
  })

  it('keeps Shift on Left and Right even where the computer only types plain arrows', () => {
    for (const arrow of ['Left', 'Right']) {
      const shifted = key(`Arrow${arrow}`, { shiftKey: true })
      expect(typing(shifted, all, '', false)).toEqual({ key: `S-${arrow}` })
      expect(typing(shifted, (k) => k === arrow, '', false)).toBeUndefined()
    }
  })

  it('types with Ctrl what a terminal does, and leaves ^C over a selection to copy it', () => {
    for (const k of ['c', 'd', 'a', 'e', 'u', 'C'])
      expect(typing(key(k, { ctrlKey: true }), all, '', false), k).toEqual({ key: `C-${k.toLowerCase()}` })
    expect(typing(key('c', { ctrlKey: true }), all, '', true)).toBeUndefined()
    expect(typing(key('d', { ctrlKey: true }), all, '', true)).toEqual({ key: 'C-d' })
    expect(typing(key('v', { ctrlKey: true }), all, '', false)).toBeUndefined()
    // One that lists ^C alone of them types it alone.
    expect(typing(key('c', { ctrlKey: true }), some, '', false)).toEqual({ key: 'C-c' })
    expect(typing(key('d', { ctrlKey: true }), some, '', false)).toBeUndefined()
  })

  it('types a character the computer types, and puts one it does not in the line', () => {
    expect(typing(key('a'), all, '', false)).toEqual({ key: 'a' })
    expect(typing(key('/'), all, '', false)).toEqual({ key: '/' })
    expect(typing(key('y'), some, '', false)).toEqual({ key: 'y' })
    for (const k of ['a', '/', 'é', '中', '😀']) expect(typing(key(k), some, '', false), k).toEqual({ text: k })
    expect(typing(key('é'), all, '', false)).toEqual({ text: 'é' })
  })

  it('puts every character after a line in the line, in the order typed, and keys still go as keys', () => {
    for (const k of ['y', '1', ' ', 'a']) expect(typing(key(k), all, 'ls', false), k).toEqual({ text: k })
    expect(typing(key('Enter'), all, 'ls', false)).toEqual({ key: 'Enter' })
  })

  it('leaves the screen on Ctrl+], and gives Escape, with Shift or not, to the agent', () => {
    expect(typing(key(']', { ctrlKey: true, code: 'BracketRight' }), all, '', false)).toEqual({ leave: true })
    expect(typing(key(']', { ctrlKey: true }), some, 'ls', true)).toEqual({ leave: true })
    // Where ] is elsewhere, the key where an American keyboard has it leaves.
    expect(typing(key('+', { ctrlKey: true, code: 'BracketRight' }), all, '', false)).toEqual({ leave: true })
    expect(typing(key(']', { ctrlKey: true, altKey: true }), all, '', false)).toBeUndefined()
    expect(typing(key('Escape'), all, '', false)).toEqual({ key: 'Escape' })
    expect(typing(key('Escape', { shiftKey: true }), all, '', false)).toEqual({ key: 'Escape' })
  })

  it('leaves to the browser and the system what is theirs, and keys the computer does not type', () => {
    for (const extra of [{ metaKey: true }, { altKey: true }, { isComposing: true }, { ctrlKey: true, altKey: true }])
      expect(typing(key('c', extra), all, '', false), JSON.stringify(extra)).toBeUndefined()
    for (const k of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'F5', 'Dead', 'Process', 'Unidentified'])
      expect(typing(key(k), all, '', false), k).toBeUndefined()
    for (const k of ['Home', 'End', 'PageUp', 'PageDown', 'Delete'])
      expect(typing(key(k), some, '', false), k).toBeUndefined()
  })
})
