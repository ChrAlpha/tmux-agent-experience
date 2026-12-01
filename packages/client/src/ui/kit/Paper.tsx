import type { ComponentChildren } from 'preact'
import { Surface } from '../axiom'
import { cls } from './cls'

// Paper is what floats over the plane and asks for the person: a sheet with
// a black shadow and 2 px corners, and an edge on top in the colour of what
// it asks, if it asks something.
export function Paper({
  edge,
  depth = 8,
  class: name,
  label,
  children,
}: {
  edge?: 'needs' | 'danger' | 'accent'
  depth?: 2 | 6 | 8 | 16
  class?: string
  label?: string
  children: ComponentChildren
}) {
  return (
    <Surface
      class={cls('paper', `depth-${depth}`, edge && `edge-${edge}`, name)}
      layers="elevation fill"
      aria-label={label}
    >
      {children}
    </Surface>
  )
}
