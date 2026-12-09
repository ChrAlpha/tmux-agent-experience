import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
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

// Island is the bar at a stage's foot, glass over what scrolls beneath it,
// as high as what it holds: a decision, or the composer. What it holds is
// simply there as it changes, as what the watch brings is; what scrolls
// above keeps clear of it. Its guard shows while its buttons hold still.
export function Island({
  children,
  arming,
  class: name,
  label,
}: {
  children: ComponentChildren
  arming?: boolean
  class?: string
  label?: string
}) {
  return (
    <section
      class={cls('island glass', wide.value ? 'island-d' : 'island-p', arming && 'arming', name)}
      aria-label={label}
    >
      {children}
      <span class="guard" aria-hidden="true" />
    </section>
  )
}
