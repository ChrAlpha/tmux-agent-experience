import type { ComponentChildren, RefObject } from 'preact'
import { useId, useLayoutEffect, useRef } from 'preact/hooks'
import { Button } from '../kit/Button'
import { focusOn, nowhere } from '../kit/focus'

// Ask asks, in the row of what it would take away, whether the person
// means it: what goes with it, the way to cancel, which takes the focus as
// it opens, and the last step, in red, while it can be taken. Escape
// cancels, wherever the focus is in it. While the last step runs, a spinner
// says so and nothing in it can be pressed, Cancel included, since what
// runs is no longer the person's to cancel: its buttons say they cannot be
// pressed rather than being disabled, which would drop the focus they hold.
export function Ask({
  yes,
  can,
  busy = false,
  keep,
  go,
  children,
}: {
  yes: string
  can: boolean
  busy?: boolean
  keep: () => void
  go: () => void
  children: ComponentChildren
}) {
  const box = useRef<HTMLFieldSetElement>(null)
  const said = useId()
  useLayoutEffect(() => {
    focusOn(box.current?.querySelector('[data-safe]'))
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  const stay = () => busy || keep()
  const off = !can || busy
  return (
    <fieldset
      class="crow-ask"
      ref={box}
      aria-labelledby={said}
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        stay()
      }}
    >
      <p class="crow-ask-t" id={said}>
        {children}
      </p>
      <div class="crow-ask-f">
        {busy && <span class="spin" aria-hidden="true" />}
        <Button kind="plain" size="sm" data-safe aria-disabled={busy} onClick={stay}>
          Cancel
        </Button>
        <Button kind="danger" size="sm" aria-disabled={off} onClick={() => off || go()}>
          {yes}
        </Button>
      </div>
    </fieldset>
  )
}

// useRefocus gives the focus back to what opened a confirmation once it
// closes, when closing it left the focus nowhere.
export function useRefocus(open: boolean, scope: RefObject<HTMLElement | null>, opener: string) {
  const was = useRef(open)
  useLayoutEffect(() => {
    if (was.current && !open && nowhere()) focusOn(scope.current?.querySelector(opener))
    was.current = open
  }, [open, scope, opener])
}
