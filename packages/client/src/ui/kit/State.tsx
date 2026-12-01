import type { ComponentChildren } from 'preact'
import { cls } from './cls'

// State is what a screen shows in place of its content: that it is still
// to come, that there is none yet and what comes next, or why it failed.
export function State({
  kind = 'empty',
  title,
  children,
  action,
  class: name,
}: {
  kind?: 'empty' | 'loading' | 'error'
  title?: ComponentChildren
  children?: ComponentChildren
  action?: ComponentChildren
  class?: string
}) {
  return (
    <div
      class={cls('state', `state-${kind}`, name)}
      role={kind === 'error' ? 'alert' : undefined}
      aria-busy={kind === 'loading'}
    >
      {kind === 'loading' && <Dots />}
      {title && <p class="state-title">{title}</p>}
      {children && <div class="state-body">{children}</div>}
      {action && <div class="state-action">{action}</div>}
    </div>
  )
}

// Dots are the progress of what runs, as Windows Phone drew it: five dots
// that fly across and settle. The page shows them for one thing at a time.
export function Dots({ class: name }: { class?: string }) {
  return (
    <span class={cls('dots', name)} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  )
}
