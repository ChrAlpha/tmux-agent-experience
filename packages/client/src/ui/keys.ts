import { signal } from '@preact/signals'
import { useContext, useLayoutEffect, useRef } from 'preact/hooks'
import { Leaving } from './kit/leave'

// The keys a keyboard of its own gives the page, as a window kept open on a
// computer's desk has one: n goes on to the next session that waits on the
// person, j and k down and up the list of sessions, 1, 2 and 3 to a
// session's turns, screen and changes, g shows it in tmux, [ shows or hides
// the list, and / goes to its message box, or the line over a screen's
// keys, which Escape leaves; i gives the keyboard to the screen itself,
// which Ctrl+] takes back. A screen hears those it offers. Chords decide
// what a session asks wherever the focus is: Cmd or Ctrl with Enter allows,
// with Backspace denies, and with Shift too denies with a note where the
// agent takes one. A held key
// acts once, as what it does may move what the next press meets, but j and
// k step on, as a list's arrows do. And the keys a pane's screen types
// while it has the keyboard.

// What the person types in, where every key is theirs: a field, and a
// pane's screen while it has the keyboard.
const fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .terminal'

// What hears keys of its own while it is open: a popover, which is in the
// page shut too, and a sheet.
const open = ':popover-open, [role=dialog]:not([popover])'

/** What of a key press the page reads. */
export type Press = Pick<
  KeyboardEvent,
  'key' | 'repeat' | 'defaultPrevented' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey'
> & {
  target: EventTarget | null
}

// The keys a held key repeats: those that step along a list.
const steps = new Set(['j', 'k'])

// pressed is the key a press gives the page, where it is the page's to hear:
// not once something else took it, nor with a modifier, the browser's or
// the system's, nor while the person types or composes a character, nor
// while a popover or a sheet is open, nor again while it is held, but for a
// step along a list.
export function pressed(e: Press): string | undefined {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return undefined
  if (e.repeat && !steps.has(e.key)) return undefined
  const at = e.target as Element | null
  if (at?.closest?.(fields) || document.querySelector(open)) return undefined
  return e.key
}

/** What each key a screen offers does; a key it does not offer now is left out, or false. */
export type Keys = Record<string, (() => void) | false | null | undefined>

// useKeys hears the keys a screen offers from the moment it shows, each as
// it offers it at the press, and keeps them from the browser.
export function useKeys(keys: Keys) {
  useHeard(keys, pressed)
}

/** Whether this keyboard holds chords with Cmd, as Apple's do, rather than Ctrl. */
export const apple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** The key that holds a chord on this keyboard, as the page names it. */
export const mod = apple ? '⌘' : 'Ctrl'

/** The chords the page hears. */
export type Chord = 'mod+Enter' | 'mod+Backspace' | 'mod+shift+Backspace'

// chorded is the chord a press gives the page: Cmd on Apple's keyboards,
// Ctrl on others, with Enter, or Backspace, with Shift or not; never while
// a pane's screen has the keyboard, nor while a popover or a sheet is open,
// nor again while it is held: a decision is pressed for each request.
// Backspace edits text in a field, where it is the field's.
export function chorded(e: Press & Pick<KeyboardEvent, 'shiftKey'>): Chord | undefined {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.repeat) return undefined
  if (apple ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return undefined
  const at = e.target as Element | null
  if (at?.closest?.('.terminal') || document.querySelector(open)) return undefined
  if (e.key === 'Enter' && !e.shiftKey) return 'mod+Enter'
  if (e.key !== 'Backspace' || at?.closest?.(fields)) return undefined
  return e.shiftKey ? 'mod+shift+Backspace' : 'mod+Backspace'
}

// useChords hears the chords a screen offers, as useKeys its keys.
export function useChords(chords: Partial<Record<Chord, (() => void) | false | null | undefined>>) {
  useHeard(chords, chorded)
}

function useHeard<K extends string>(
  offered: Partial<Record<K, (() => void) | false | null | undefined>>,
  read: (e: KeyboardEvent) => K | undefined,
) {
  const now = useRef(offered)
  now.current = offered
  // A phone's page that leaves takes no key: the one coming in does.
  const leaving = useRef(false)
  leaving.current = useContext(Leaving)
  useLayoutEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (leaving.current) return
      const key = read(e)
      const run = key === undefined ? undefined : now.current[key]
      if (!run) return
      e.preventDefault()
      run()
    }
    document.addEventListener('keydown', press)
    return () => document.removeEventListener('keydown', press)
  }, [read])
}

/** A key the status line names beside a list, with what it does. */
export interface Hint {
  keys: string
  label: string
}

/** The keys the stage that shows offers, for the status line to name. */
export const hints = signal<readonly Hint[]>([])

// useHints names the keys a stage offers while it shows.
export function useHints(list: readonly Hint[]) {
  const said = list.map((h) => `${h.keys}\u0000${h.label}`).join('\u0001')
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the list says is its identity
  useLayoutEffect(() => {
    hints.value = list
    return () => {
      if (hints.value === list) hints.value = []
    }
  }, [said])
}

/** Whether a pane's screen has the keyboard, which the rest of the page dims for. */
export const capturing = signal(false)

// along is where a step by goes from at in a list of n: the first going
// down from nowhere and the last going up, and no further than either end.
export function along(n: number, at: number, by: 1 | -1): number {
  if (!n) return -1
  if (at < 0 || at >= n) return by > 0 ? 0 : n - 1
  return Math.min(n - 1, Math.max(0, at + by))
}

/** What a key pressed on a pane's screen does: types a key, by tmux's name; puts text in the line over the keys; or leaves the screen. */
export type Typing = { key: string } | { text: string } | { leave: true }

/** What of a key press a pane's screen reads. */
export type Typed = Pick<KeyboardEvent, 'key' | 'code' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

// The keys a keyboard names, by tmux's names, with Space handled as text too.
const named: Record<string, string> = {
  Enter: 'Enter',
  Escape: 'Escape',
  Tab: 'Tab',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PPage',
  PageDown: 'NPage',
  Backspace: 'BSpace',
  Delete: 'DC',
}
const shifted: Record<string, string> = {
  Tab: 'BTab',
  ArrowLeft: 'S-Left',
  ArrowRight: 'S-Right',
}

// The letters a screen types with Ctrl, as a terminal does: to stop, end
// input, and go to the start of a line or its end, or erase it.
const control = ['c', 'd', 'a', 'e', 'u']

// typing is what a key pressed on a pane's screen does, as a terminal takes
// it, where can says which keys the computer types and line is what the
// line over the keys holds: a key it types goes as that key; a character it
// does not, and any after a line, goes into the line, to keep the order the
// person typed in. Ctrl+] leaves the screen, as it leaves telnet: Escape,
// with Shift or not, is the agent's. Where ] takes another key, the key
// where it is on an American keyboard leaves too. It leaves to the browser
// and the system a key with Alt or ⌘, one that composes a character, ^C
// over text the person selected, which copies it, and any key the computer
// does not type.
export function typing(e: Typed, can: (key: string) => boolean, line: string, selected: boolean): Typing | undefined {
  if (e.isComposing || e.metaKey || e.altKey) return undefined
  if (e.ctrlKey) {
    if (e.key === ']' || e.code === 'BracketRight') return { leave: true }
    const letter = e.key.toLowerCase()
    const key = `C-${letter}`
    return control.includes(letter) && !(letter === 'c' && selected) && can(key) ? { key } : undefined
  }
  if (e.key === ' ') return !line && can('Space') ? { key: 'Space' } : { text: ' ' }
  const key = (e.shiftKey && shifted[e.key]) || named[e.key]
  if (key) return can(key) ? { key } : undefined
  if ([...e.key].length !== 1) return undefined
  return !line && can(e.key) ? { key: e.key } : { text: e.key }
}
