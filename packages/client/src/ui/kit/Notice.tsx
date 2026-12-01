import type { ComponentChildren } from 'preact'
import { cls } from './cls'

// Notice says something about what shows beside it, with an edge in the
// colour of its role: information, something that waits on the person, or
// a failure. It never covers what it speaks of.
export function Notice({
  tone = 'info',
  role,
  class: name,
  children,
  actions,
}: {
  tone?: 'info' | 'needs' | 'danger'
  role?: 'status' | 'alert'
  class?: string
  children: ComponentChildren
  actions?: ComponentChildren
}) {
  return (
    <div class={cls('notice', tone, name)} role={role}>
      <div class="notice-text">{children}</div>
      {actions && <div class="notice-actions">{actions}</div>}
    </div>
  )
}
