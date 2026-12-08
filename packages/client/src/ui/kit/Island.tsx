import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { wide } from '../frame'
import { cls } from './cls'

/** How long a bar's buttons hold still after what they act on changed under the person's finger. */
export const guardMs = 350

// useGuard arms for a moment each time what a bar acts on changes after it
// first showed: a tap meant for what was there lands on nothing.
export function useGuard(target: string | undefined): boolean {
  const [arming, setArming] = useState(false)
  const was = useRef(target)
  useEffect(() => {
    if (was.current === target) return
    was.current = target
    if (target === undefined) return
    setArming(true)
    const t = setTimeout(() => setArming(false), guardMs)
    return () => clearTimeout(t)
  }, [target])
  return arming
}

// Island is the bar at a stage's foot, glass over what scrolls beneath it,
// of a fixed height so that nothing above it moves as what it holds
// changes: a decision, or the composer. Its guard shows while its buttons
// hold still.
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
