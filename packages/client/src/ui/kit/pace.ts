import { useEffect, useRef } from 'preact/hooks'

// pace is how long a read of what changes with nothing to report, a
// screen, lasts before it is read again: two seconds while the window has
// the focus, six while it shows without it, as a window kept open beside
// the one the person works in on a desk does, and for as long as it is
// hidden.
export function pace(hidden: boolean, focused: boolean): number | undefined {
  if (hidden) return undefined
  return focused ? 2_000 : 6_000
}

// rereads reads again, once a read is as old as pace says, from one the
// caller just made, and at once where one is due as the window shows again
// or gets the focus back. It returns the way to stop.
export function rereads(read: () => void): () => void {
  let last = Date.now()
  let next: ReturnType<typeof setTimeout> | undefined
  const due = () => {
    clearTimeout(next)
    const wait = pace(document.hidden, document.hasFocus())
    if (wait === undefined) return
    const left = last + wait - Date.now()
    if (left > 0) {
      next = setTimeout(due, left)
      return
    }
    last = Date.now()
    read()
    next = setTimeout(due, wait)
  }
  due()
  addEventListener('focus', due)
  document.addEventListener('visibilitychange', due)
  return () => {
    clearTimeout(next)
    removeEventListener('focus', due)
    document.removeEventListener('visibilitychange', due)
  }
}

// useRereads reads again, as rereads does, while on, from a read the caller
// makes as it turns on.
export function useRereads(read: () => void, on: boolean) {
  const latest = useRef(read)
  latest.current = read
  useEffect(() => (on ? rereads(() => latest.current()) : undefined), [on])
}
