import type { ComponentChildren } from 'preact'
import { createContext } from 'preact'
import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Down } from './icons'
import { cls } from './kit/cls'
import { useEdges } from './kit/Screen'

/**
 * follow brings the newest of what a scroller shows into view as the person
 * reads it: all of it, at the end, where it fits the room between the bar
 * and the dock, else from its top; with no unit, the end. It moves only
 * while the person follows: they have not touched what scrolls since it
 * last moved, or they are at its end; `now` moves it whatever they did, as
 * after they sent something.
 */
export type Follow = (unit?: Element | null, now?: boolean) => void

const Followed = createContext<Follow>(() => {})

export const useFollow = () => useContext(Followed)

// Scroller is what scrolls on a screen whose newest part is at its end: the
// turns, a screen. Nothing the page lays out depends on where it is
// scrolled to, so that scrolling never moves what it scrolls under. What
// it last brought into view stays there, as what it shows grows or its room
// changes, until the person touches it; at its end it stays at its end as
// its room changes, as a keyboard opens. Where `newest` is given, a control
// over its foot goes to the end while that is out of view, naming what the
// session asks there, if it asks something.
export function Scroller({ children, newest }: { children: ComponentChildren; newest?: string }) {
  const ref = useRef<HTMLElement>(null)
  // What the page last brought into view, null for the end, and whether it
  // keeps it there: until the person touches what scrolls.
  const unit = useRef<Element | null>(null)
  const kept = useRef(true)
  const atEnd = useRef(true)
  const [away, setAway] = useState(false)
  useEdges(ref)
  const read = useCallback(() => {
    const el = ref.current
    if (!el) return
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
    setAway(!atEnd.current)
  }, [])
  // place shows a unit as follow does, or the end where it is gone.
  const place = useCallback(
    (u: Element | null) => {
      const el = ref.current
      if (!el) return
      const pad = getComputedStyle(el)
      const over = Number.parseFloat(pad.paddingTop)
      const under = Number.parseFloat(pad.paddingBottom)
      const shown = u?.isConnected ? u : null
      const top = shown ? shown.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0
      const fits = !shown || el.scrollHeight - under - top <= el.clientHeight - over - under
      el.scrollTop = fits ? el.scrollHeight : top - over
      read()
    },
    [read],
  )
  const follow = useCallback<Follow>(
    (u = null, now = false) => {
      if (!now && !kept.current && !atEnd.current) return
      unit.current = u
      kept.current = true
      place(u)
    },
    [place],
  )
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // The end stays the end as its room changes, as a keyboard opens under
    // what the person answers; else what it keeps in view stays there as
    // what it shows grows or its room changes.
    const resized = new ResizeObserver((entries) => {
      if (atEnd.current && entries.some((e) => e.target === el)) place(null)
      else if (kept.current) place(unit.current)
      else read()
    })
    const observe = () => {
      resized.disconnect()
      resized.observe(el)
      for (const child of el.children) resized.observe(child)
    }
    observe()
    const replaced = new MutationObserver(observe)
    replaced.observe(el, { childList: true })
    // The person's own touch lets go of what the page kept in view.
    const touched = () => {
      kept.current = false
    }
    const touches = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
    for (const t of touches) el.addEventListener(t, touched, { passive: true })
    return () => {
      replaced.disconnect()
      resized.disconnect()
      for (const t of touches) el.removeEventListener(t, touched)
    }
  }, [place, read])
  return (
    <>
      <main class="scroll" ref={ref} onScroll={read}>
        <Followed.Provider value={follow}>{children}</Followed.Provider>
      </main>
      {newest !== undefined && away && (
        <button
          class={cls('to-newest', newest && 'needs')}
          type="button"
          aria-label={newest ? `Go to what it asks: ${newest}` : 'Go to the end'}
          onClick={() => follow(null, true)}
        >
          {newest}
          <Down />
        </button>
      )}
    </>
  )
}
