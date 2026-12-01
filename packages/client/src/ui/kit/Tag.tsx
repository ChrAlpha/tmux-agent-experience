import type { ComponentChildren } from 'preact'
import type { Where } from '../../places'
import { Branch } from '../icons'
import { cls } from './cls'

// Tag names a quality of what it sits beside, in a hairline box: this
// device, uncommitted, subagent.
export const Tag = ({ children, class: name }: { children: ComponentChildren; class?: string }) => (
  <span class={cls('tag', name)}>{children}</span>
)

// place is where in its project a session runs, in words: the branch its
// work tree has checked out, wherever tmag names one, and the directory
// below the work tree's top.
export const place = (w: Where | undefined) => (w ? [w.branch, w.sub].filter(Boolean).join(' · ') : '')

// Place shows where in its project a session runs, the branch first with its
// glyph, cut at its end where it does not fit.
export function Place({ w, class: name }: { w: Where | undefined; class?: string }) {
  const text = place(w)
  if (!text) return null
  return (
    <span class={cls('place', w?.worktree && 'tree', name)}>
      {w?.branch && <Branch />}
      <span class="place-text">{text}</span>
    </span>
  )
}
