import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { along, type Press, pressed } from './keys'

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

  it('leaves a press something else took, or one that composes a character', () => {
    expect(pressed(press('g', { defaultPrevented: true }))).toBeUndefined()
    expect(pressed(press('n', { isComposing: true }))).toBeUndefined()
  })

  it('leaves every key to what the person types in', () => {
    for (const field of ['input', 'textarea', 'select', '[contenteditable]:not([contenteditable="false"])'])
      expect(pressed(press('j', { target: on(field) as unknown as EventTarget })), field).toBeUndefined()
  })

  it('hears nothing while a menu or a confirmation is open, which hear keys of their own', () => {
    shown = ['[role=menu]']
    expect(pressed(press('j'))).toBeUndefined()
    shown = ['.confirm']
    expect(pressed(press('n'))).toBeUndefined()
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
