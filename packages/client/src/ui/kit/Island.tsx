import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { wide } from '../frame'
import { cls } from './cls'

/** How long a bar's buttons hold still after what they act on changed under the person's finger. */
export const guardMs = 350

// useGuard holds a bar still for a moment each time what it acts on
// changes, as it first shows too: a tap, a key or a chord meant for what was
// there acts on nothing. It holds from the render that shows the change, so
// no frame shows the new target unguarded.
export function useGuard(target: string): boolean {
  const was = useRef<string | null>(null)
  const since = useRef(0)
  if (was.current !== target) {
    was.current = target
    since.current = performance.now()
  }
  const left = since.current + guardMs - performance.now()
  const [, wake] = useState(0)
  useEffect(() => {
    if (left <= 0) return
    const t = setTimeout(() => wake((n) => n + 1), left)
    return () => clearTimeout(t)
  })
  return left > 0
}

// What an island last measured, by the slot it shows in: one that comes in
// another's place starts from there.
const heights = new WeakMap<Element, number>()

// lasts is how long a motion token says a move takes, in ms, written in
// seconds or not.
const lasts = (css: CSSStyleDeclaration, token: string) => {
  const time = css.getPropertyValue(token).trim()
  return Number.parseFloat(time) * (time.endsWith('ms') ? 1 : 1000)
}

// Island is the bar at a stage's foot, glass over what scrolls beneath it,
// as high as what it holds: a decision, or the composer. As what it holds
// changes kind, it grows or shrinks to its new height and what it now
// holds fades in, whether it holds it anew, as a decision that comes in
// the composer's place, or the same island shows something else (its
// `kind`), as a decision's note or another request; what scrolls above
// keeps clear of it as it moves. Its guard shows while its buttons hold
// still.
export function Island({
  children,
  arming,
  kind = '',
  class: name,
  label,
}: {
  children: ComponentChildren
  arming?: boolean
  /** What it holds, which it shows as new as this changes. */
  kind?: string
  class?: string
  label?: string
}) {
  const box = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    const slot = el?.parentElement
    if (!el || !slot) return
    const sizes = new ResizeObserver(() => heights.set(slot, el.getBoundingClientRect().height))
    sizes.observe(el)
    return () => sizes.disconnect()
  }, [])
  const was = useRef<string | null>(null)
  const morph = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    const slot = el?.parentElement
    const same = was.current === kind
    was.current = kind
    // An island first drawn where none showed comes in with its page.
    const from = slot ? heights.get(slot) : undefined
    if (!el || same || from === undefined) return
    morph.current?.cancel()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const css = getComputedStyle(el)
    const to = el.getBoundingClientRect().height
    // Its edge moves a few pixels a frame at most, starting and stopping
    // gently, as what rides on it does: a morph, not a step.
    if (Math.abs(to - from) >= 1)
      morph.current = el.animate(
        [
          { height: `${from}px`, overflow: 'clip' },
          { height: `${to}px`, overflow: 'clip' },
        ],
        { duration: lasts(css, '--d-3'), easing: 'ease-in-out' },
      )
    for (const part of el.children)
      if (!part.classList.contains('guard'))
        part.animate({ opacity: [0, 1] }, { duration: lasts(css, '--d-2'), easing: css.getPropertyValue('--ease') })
  }, [kind])
  return (
    <section
      ref={box}
      class={cls('island glass', wide.value ? 'island-d' : 'island-p', arming && 'arming', name)}
      aria-label={label}
    >
      {children}
      <span class="guard" aria-hidden="true" />
    </section>
  )
}
