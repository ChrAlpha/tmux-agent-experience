import { useLayoutEffect, useRef, useState } from 'preact/hooks'

/**
 * follow brings the newest of what the turns show into view as the person
 * reads them: all of it, at the end, where it fits the room above the
 * island, else from its top; with no unit, the end. It moves only while
 * the person follows: they have not touched what scrolls since it last
 * moved, or they are at its end; `now` moves it whatever they did, as after
 * they sent something.
 */
export type Follow = (unit?: Element | null, now?: boolean) => void

/**
 * hold keeps where an element shows, as the person scrolls, until what is
 * above it changes; it gives the way to put it back there once that
 * changed, which leaves what shows to the person.
 */
export type Hold = (unit: Element | null | undefined) => () => void

/** What the turns know of the person who reads them. */
export interface Reader {
  hold: Hold
  /** The first of these texts in the person's view, where they read on their own and do not follow the newest. */
  reads: (texts: Iterable<Element>) => Element | undefined
}

/** The least room, in px, that what scrolls keeps between its end and the island. */
const clear = 20

// useFollow keeps what scrolls on the newest of what it shows. Nothing the
// page lays out depends on where it is scrolled to, so that scrolling
// never moves what it scrolls under. What it last brought into view stays
// there, as what it shows grows or its room changes, until the person
// touches it; at its end it stays at its end as its room changes, as a
// keyboard opens. What it brings into view, whether the person asked to see
// it or not, is there at once.
export function useFollow(ref: { current: HTMLElement | null }) {
  const unit = useRef<Element | null>(null)
  const kept = useRef(true)
  const atEnd = useRef(true)
  const held = useRef<{ unit: Element; at: number } | null>(null)
  const [away, setAway] = useState(false)
  // offset is how far below the top of what scrolls an element shows.
  const offset = (el: HTMLElement, u: Element) => u.getBoundingClientRect().top - el.getBoundingClientRect().top
  const read = () => {
    const el = ref.current
    if (!el) return
    const below = el.scrollHeight - el.scrollTop - el.clientHeight
    atEnd.current = below < 2
    // With no more than that room below, all of the end is in sight.
    setAway(below > clear)
    if (held.current) held.current.at = offset(el, held.current.unit)
  }
  // to is where what scrolls shows a unit as follow does, or the end where
  // it is gone.
  const to = (el: HTMLElement, u: Element | null) => {
    const pad = getComputedStyle(el)
    const over = Number.parseFloat(pad.paddingTop)
    const under = Number.parseFloat(pad.paddingBottom)
    const shown = u?.isConnected ? u : null
    const top = shown ? shown.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0
    const end = el.scrollHeight - el.clientHeight
    const fits = !shown || el.scrollHeight - under - top <= el.clientHeight - over - under
    return fits ? end : Math.max(0, Math.min(end, top - over))
  }
  const place = (u: Element | null) => {
    const el = ref.current
    if (!el) return
    el.scrollTop = to(el, u)
    read()
  }
  const follow: Follow = (u = null, now = false) => {
    if (!now && !kept.current && !atEnd.current) return
    unit.current = u
    kept.current = true
    place(u)
  }
  // A browser may keep what shows in place itself as what is above it
  // changes, or not: where the element shows says how far to scroll.
  const hold: Hold = (u) => {
    const el = ref.current
    if (!el || !u) return () => {}
    const h = { unit: u, at: offset(el, u) }
    held.current = h
    return () => {
      if (held.current !== h) return
      held.current = null
      if (!u.isConnected) return
      kept.current = false
      el.scrollTop += offset(el, u) - h.at
      read()
      // What shows is the person's, though it may end what scrolls.
      atEnd.current = false
    }
  }
  const reads: Reader['reads'] = (texts) => {
    const el = ref.current
    if (!el || kept.current || atEnd.current) return undefined
    const room = el.getBoundingClientRect()
    return [...texts].find((t) => {
      const box = t.getBoundingClientRect()
      return box.bottom > room.top && box.top < room.bottom
    })
  }
  const latest = useRef({ place, read })
  latest.current = { place, read }
  // biome-ignore lint/correctness/useExhaustiveDependencies: it observes the one element it was given for as long as it lives
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const resized = new ResizeObserver((entries) => {
      if (atEnd.current && entries.some((e) => e.target === el)) latest.current.place(null)
      else if (kept.current) latest.current.place(unit.current)
      else latest.current.read()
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
  }, [])
  return { follow, reader: { hold, reads }, away, read }
}
