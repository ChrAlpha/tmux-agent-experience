import type { VNode } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { going } from '../../store'

/** How long a page takes to come in, and the one it covers to go. */
const moveMs = 420

interface Shown {
  key: string
  node: VNode
}

// Phone shows one page at a time, the way the person went: a page they go
// on to slides in over the one they leave, one they go back to slides out
// from over it, and what waits next rises in place of the one they decided.
// A page that changes in place, as another lens, changes without moving.
export function Phone({ page, pageKey }: { page: VNode; pageKey: string }) {
  const shown = useRef<Shown | null>(null)
  const [moving, setMoving] = useState<{ was: Shown; way: 'push' | 'pop' | 'up' } | null>(null)
  useLayoutEffect(() => {
    const was = shown.current
    if (!was || was.key === pageKey || going.value === 'none') return
    setMoving({ was, way: going.value === 'back' ? 'pop' : going.value === 'up' ? 'up' : 'push' })
    const t = setTimeout(() => setMoving(null), moveMs)
    return () => clearTimeout(t)
  }, [pageKey])
  useLayoutEffect(() => {
    shown.current = { key: pageKey, node: page }
  })
  const m = moving && moving.was.key !== pageKey ? moving : null
  return (
    <div class="p-root">
      {m && (
        <div key={`was:${m.was.key}`} class={`p-layer p-old out-${m.way}`} inert>
          {m.was.node}
        </div>
      )}
      <div key={pageKey} class={`p-layer${m ? ` in-${m.way}` : ''}`}>
        {page}
      </div>
    </div>
  )
}
