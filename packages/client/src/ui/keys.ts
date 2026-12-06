import { useLayoutEffect, useRef } from 'preact/hooks'

// The keys a keyboard of its own gives the page, as a window kept open on a
// computer's desk has one: n goes on to the next session that waits on the
// person, j and k down and up the list of sessions, 1, 2 and 3 to a
// session's turns, screen and changes, g shows it in tmux, and / goes to
// its message box, which Escape leaves. A screen hears those it offers.

// What the person types in, where every key is theirs.
const typing = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

// What hears keys of its own while it is open: a menu, a confirmation.
const open = '[role=menu], .confirm'

/** What of a key press the page reads. */
export type Press = Pick<
  KeyboardEvent,
  'key' | 'defaultPrevented' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey'
> & {
  target: EventTarget | null
}

// pressed is the key a press gives the page, where it is the page's to hear:
// not once something else took it, nor with a modifier, the browser's or
// the system's, nor while the person types or composes a character, nor
// while a menu or a confirmation is open.
export function pressed(e: Press): string | undefined {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return undefined
  const at = e.target as Element | null
  if (at?.closest?.(typing) || document.querySelector(open)) return undefined
  return e.key
}

/** What each key a screen offers does; a key it does not offer now is left out, or false. */
export type Keys = Record<string, (() => void) | false | null | undefined>

// useKeys hears the keys a screen offers from the moment it shows, each as
// it offers it at the press, and keeps them from the browser.
export function useKeys(keys: Keys) {
  const offered = useRef(keys)
  offered.current = keys
  useLayoutEffect(() => {
    const press = (e: KeyboardEvent) => {
      const key = pressed(e)
      const run = key === undefined ? undefined : offered.current[key]
      if (!run) return
      e.preventDefault()
      run()
    }
    document.addEventListener('keydown', press)
    return () => document.removeEventListener('keydown', press)
  }, [])
}

// along is where a step by goes from at in a list of n: the first going
// down from nowhere and the last going up, and no further than either end.
export function along(n: number, at: number, by: 1 | -1): number {
  if (!n) return -1
  if (at < 0 || at >= n) return by > 0 ? 0 : n - 1
  return Math.min(n - 1, Math.max(0, at + by))
}
