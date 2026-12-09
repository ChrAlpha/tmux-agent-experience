import { createContext, type RefObject } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'

/**
 * Whether what holds this is leaving, a phone's page, a sheet or a fold: still
 * drawn as it goes, but no longer what the person looks at, so it takes no
 * key and sees nothing.
 */
export const Leaving = createContext(false)

// useLeaving keeps what showed a moment more as it goes: the last value
// that was not null, and whether it is leaving now, while the element that
// draws it (el) plays what it plays as it leaves, its `.out` animations,
// its own or those of what it holds, which may learn it leaves through
// `Leaving` a render later; then it is gone. What shows again before that
// shows at once, and what never animates leaves at once.
export function useLeaving<T>(value: T | null | undefined, el: RefObject<Element | null>) {
  const last = useRef<T | null>(null)
  const [, gone] = useState(0)
  const leaving = value == null && last.current !== null
  if (value != null) last.current = value
  useLayoutEffect(() => {
    if (!leaving) return
    let live = true
    // What it plays is read on the next frame, once what it holds has drawn
    // itself leaving. What leaves as long as it shows, as a spinner turns,
    // is not waited for.
    const frame = requestAnimationFrame(() => {
      const ends = (el.current?.getAnimations({ subtree: true }) ?? [])
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
        .map((a) => a.finished.catch(() => undefined))
      void Promise.all(ends).then(() => {
        if (!live) return
        last.current = null
        gone((n) => n + 1)
      })
    })
    return () => {
      live = false
      cancelAnimationFrame(frame)
    }
  }, [leaving, el])
  return { shown: last.current, leaving }
}
