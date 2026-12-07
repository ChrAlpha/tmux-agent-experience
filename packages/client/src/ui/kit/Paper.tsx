import type { ComponentChildren } from 'preact'
import { Surface } from '../axiom'
import { cls } from './cls'

// Paper is a sheet that holds something apart from the plane: floating over
// it with a black shadow by its depth, or, at no depth, in its flow, drawn
// by a hairline.
export function Paper({
  depth = 8,
  class: name,
  label,
  children,
}: {
  depth?: 0 | 2 | 6 | 8 | 16
  class?: string
  label?: string
  children: ComponentChildren
}) {
  return (
    <Surface class={cls('paper', `depth-${depth}`, name)} layers="elevation fill" aria-label={label}>
      {children}
    </Surface>
  )
}
