import type { ComponentChildren } from 'preact'
import { useContext, useRef } from 'preact/hooks'
import { cls } from './cls'
import { Leaving, useLeaving } from './leave'

// Fold is what a disclosure the person presses opens: it grows from nothing
// as it opens and closes back to nothing, so what lies under it moves along
// rather than jumping, and turns back from wherever it is if pressed again
// meanwhile. What it holds is drawn only while it shows, and stays as it
// was while it closes, knowing it leaves (`Leaving`). One open as it is
// first drawn is simply there, as the page it is on comes in whole. What
// shows by itself, rather than by a press, is no fold: it is simply there.
export function Fold({ open, children, class: name }: { open: boolean; children: ComponentChildren; class?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const held = useRef<ComponentChildren>(null)
  const still = useRef(open)
  const outer = useContext(Leaving)
  const { shown, leaving } = useLeaving(open || null, box)
  if (open) held.current = children
  if (!shown) {
    still.current = false
    return null
  }
  return (
    <div
      ref={box}
      class={cls('fold', still.current && 'is-still', leaving && 'out', name)}
      inert={leaving || undefined}
    >
      <div class="fold-in">
        <Leaving.Provider value={outer || leaving}>{held.current}</Leaving.Provider>
      </div>
    </div>
  )
}
