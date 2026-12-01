import type { ComponentChildren } from 'preact'
import { createContext } from 'preact'
import { useCallback, useContext, useLayoutEffect, useRef } from 'preact/hooks'
import { useEdges } from './kit/Screen'

// Follow keeps a scroller at its end when what it shows changes, as long as
// the person has not scrolled away from it, or brings it there.
const Follow = createContext((_pin?: boolean) => {})

export const useFollow = () => useContext(Follow)

// Scroller is what scrolls on a screen that keeps its place at its end: the
// turns, a screen. onReading hears whether the person scrolled away from the
// end to read.
export function Scroller({
  children,
  onReading,
}: {
  children: ComponentChildren
  onReading?: (reading: boolean) => void
}) {
  const ref = useRef<HTMLElement>(null)
  const stick = useRef(true)
  // Where the page itself last scrolled to: the scroll event that follows
  // is the page's, though what grows meanwhile, a card in the dock, takes
  // the end further away before it arrives.
  const ours = useRef<number | undefined>(undefined)
  useEdges(ref)
  const follow = useCallback((pin = false) => {
    const el = ref.current
    if (pin) stick.current = true
    if (!el || !stick.current) return
    const was = el.scrollTop
    el.scrollTop = el.scrollHeight
    if (el.scrollTop !== was) ours.current = el.scrollTop
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: a scroller starts at its end, which the person reads from
  useLayoutEffect(() => onReading?.(false), [])
  useLayoutEffect(() => {
    // A keyboard that opens makes the scroller shorter, and what it shows
    // grows by itself too: the screen under a running turn, read later.
    const el = ref.current
    if (!el) return
    const resized = new ResizeObserver(() => follow())
    const observe = () => {
      resized.disconnect()
      resized.observe(el)
      for (const child of el.children) resized.observe(child)
    }
    observe()
    const replaced = new MutationObserver(observe)
    replaced.observe(el, { childList: true })
    return () => {
      replaced.disconnect()
      resized.disconnect()
    }
  }, [follow])
  return (
    <main
      class="scroll"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        const page = ours.current !== undefined && Math.abs(el.scrollTop - ours.current) < 1
        ours.current = undefined
        if (page) return
        const at = el.scrollHeight - el.scrollTop - el.clientHeight < 120
        if (at !== stick.current) onReading?.(!at)
        stick.current = at
      }}
    >
      <Follow.Provider value={follow}>{children}</Follow.Provider>
    </main>
  )
}
