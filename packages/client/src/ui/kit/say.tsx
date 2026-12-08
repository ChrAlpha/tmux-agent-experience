import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { cls } from './cls'
import { Icon } from './Icon'

// The page says what became of what the person did in one place at a time,
// the latest in place of the one before: on the status line beside a list,
// in a toast over a phone's bars. What went well leaves after a few
// seconds; what went wrong stays until it is dismissed or replaced.

/** What the person may do from what the page said: go somewhere, or run something. */
export interface SayAction {
  label: string
  href?: string
  run?: () => void
}

export interface Said {
  id: number
  text: string
  error: boolean
  action?: SayAction
}

/** What the page says now, if anything. */
export const said = signal<Said | null>(null)
let made = 0
let hide: ReturnType<typeof setTimeout> | undefined

// say shows what the page says, and returns which it is.
export function say(text: string, error = false, action?: SayAction): number {
  clearTimeout(hide)
  const id = ++made
  said.value = { id, text, error, ...(action ? { action } : {}) }
  if (!error) hide = setTimeout(() => dismiss(id), action ? 6_000 : 3_000)
  return id
}

// dismiss takes away what the page says, if it still says it.
export function dismiss(id = said.value?.id) {
  if (said.value && said.value.id === id) said.value = null
}

// Spoken is what the page says, read out by assistive technology wherever
// it shows: one live region, whichever layout draws it.
export const Spoken = () => (
  <p class="hidden" role="status" aria-live="polite">
    {said.value?.text}
  </p>
)

// Act is what may be done from what the page said, with a way to dismiss
// what went wrong.
export function Act({ s }: { s: Said }) {
  const a = s.action
  if (a?.href)
    return (
      <a class="said-act" href={a.href} onClick={() => dismiss(s.id)}>
        {a.label}
      </a>
    )
  if (a)
    return (
      <button
        class="said-act"
        type="button"
        onClick={() => {
          dismiss(s.id)
          a.run?.()
        }}
      >
        {a.label}
      </button>
    )
  if (!s.error) return null
  return (
    <button class="said-act" type="button" onClick={() => dismiss(s.id)}>
      Dismiss
    </button>
  )
}

// Toast is what the page says on a phone: glass over its bars, as long as
// it says it, and a moment more as it leaves.
export function Toast({ class: name }: { class?: string }) {
  const s = said.value
  const last = useRef<Said | null>(null)
  const [, gone] = useState(0)
  if (s) last.current = s
  const id = s?.id
  useEffect(() => {
    if (id !== undefined || !last.current) return
    const t = setTimeout(() => {
      last.current = null
      gone((n) => n + 1)
    }, 200)
    return () => clearTimeout(t)
  }, [id])
  const shown = last.current
  if (!shown) return null
  return (
    <div key={shown.id} class={cls('toast glass', shown.error && 'is-error', !s && 'out', name)}>
      <Icon name={shown.error ? 'info' : 'check'} />
      <span class="toast-t" aria-hidden="true">
        {shown.text}
      </span>
      <Act s={shown} />
    </div>
  )
}
