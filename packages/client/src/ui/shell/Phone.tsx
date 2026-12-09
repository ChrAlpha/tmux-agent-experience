import type { VNode } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { going } from '../../store'
import { Leaving } from '../kit/leave'

interface Shown {
  key: string
  node: VNode
}

interface Moving {
  was: Shown
  way: 'push' | 'pop' | 'up'
}

// Phone shows one page at a time, the way the person went: a page they go
// on to slides in over the one they leave, one they go back to slides out
// from over it, and what waits next rises in place of the one they decided.
// A page that changes in place, as another lens, changes without moving.
// The page that leaves stays the page it was, where the person left it,
// until the layers have moved, out of reach of the keyboard and of assistive
// technology, and knows it is leaving (`Leaving`). A sheet over the pages
// leaves them inert.
export function Phone({ page, pageKey, covered }: { page: VNode; pageKey: string; covered: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const last = useRef<Shown | null>(null)
  const moving = useRef<Moving | null>(null)
  const [, settle] = useState(0)
  // What leaves is decided as the page changes, in the same render, so the
  // page that leaves keeps its place among the layers and is never drawn
  // anew.
  const was = last.current
  if (was && was.key !== pageKey && going.value !== 'none')
    moving.current = { was, way: going.value === 'back' ? 'pop' : going.value === 'up' ? 'up' : 'push' }
  last.current = { key: pageKey, node: page }
  const m = moving.current && moving.current.was.key !== pageKey ? moving.current : null
  useEffect(() => {
    if (!m) return
    let live = true
    const moves = [...(root.current?.children ?? [])].flatMap((layer) => layer.getAnimations())
    void Promise.all(moves.map((a) => a.finished.catch(() => undefined))).then(() => {
      if (!live || moving.current !== m) return
      moving.current = null
      settle((n) => n + 1)
    })
    return () => {
      live = false
    }
  }, [m])
  return (
    <div class="p-root" ref={root} inert={covered || undefined}>
      {m && (
        <div key={m.was.key} class={`p-layer p-old out-${m.way}`} inert aria-hidden="true">
          <Leaving.Provider value={true}>{m.was.node}</Leaving.Provider>
        </div>
      )}
      <div key={pageKey} class={`p-layer${m ? ` in-${m.way}` : ''}`}>
        <Leaving.Provider value={false}>{page}</Leaving.Provider>
      </div>
    </div>
  )
}
