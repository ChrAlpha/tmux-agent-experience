import type { ComponentChildren } from 'preact'

// Fold is what opens under a row, once there is something to show: it
// unfolds from nothing to its height as it comes, and goes at once as the
// row closes it.
export function Fold({ children }: { children: ComponentChildren }) {
  return (
    <div class="fold">
      <div class="fold-in">{children}</div>
    </div>
  )
}
