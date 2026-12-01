import { signal } from '@preact/signals'
import { createContext } from 'preact'
import { useContext } from 'preact/hooks'
import { cls } from './cls'

// The page says what became of what the person did in one place, a
// snackbar over the foot of the screen they look at: one at a time, the
// latest in place of the one before. What went well leaves after a few
// seconds; what went wrong stays until it is dismissed or replaced.

export type Say = (text: string, error?: boolean, action?: SnackAction) => void

/** What the person may do from a snackbar: go somewhere, or run something. */
export interface SnackAction {
  label: string
  href?: string
  run?: () => void
}

interface Snack {
  id: number
  text: string
  error: boolean
  action?: SnackAction
}

const snack = signal<Snack | null>(null)
let made = 0
let hide: ReturnType<typeof setTimeout> | undefined

// say shows what the page says in the snackbar, and returns which it is.
export function say(text: string, error = false, action?: SnackAction): number {
  clearTimeout(hide)
  const id = ++made
  snack.value = { id, text, error, ...(action ? { action } : {}) }
  if (!error) hide = setTimeout(() => dismiss(id), action ? 6_000 : 3_000)
  return id
}

// dismiss takes a snackbar away, if it is still the one shown.
export function dismiss(id = snack.value?.id) {
  if (snack.value && snack.value.id === id) snack.value = null
}

/** Whether a screen shows the snackbar: the one the person reads, not the list beside it. */
export const SnackHost = createContext(true)

// Snackbar shows what the page says, where the screen it is in hosts it.
export function Snackbar() {
  const s = snack.value
  if (!useContext(SnackHost)) return null
  return (
    <div class="snack-slot">
      <p class="hidden" role="status" aria-live="polite">
        {s?.text}
      </p>
      {s && (
        <div key={s.id} class={cls('snackbar', s.error && 'error')}>
          <span class="snack-text" aria-hidden="true">
            {s.text}
          </span>
          {s.action &&
            (s.action.href ? (
              <a class="snack-action" href={s.action.href} onClick={() => dismiss(s.id)}>
                {s.action.label}
              </a>
            ) : (
              <button
                class="snack-action"
                type="button"
                onClick={() => {
                  dismiss(s.id)
                  s.action?.run?.()
                }}
              >
                {s.action.label}
              </button>
            ))}
          {s.error && !s.action && (
            <button class="snack-action" type="button" onClick={() => dismiss(s.id)}>
              Dismiss
            </button>
          )}
        </div>
      )}
    </div>
  )
}
