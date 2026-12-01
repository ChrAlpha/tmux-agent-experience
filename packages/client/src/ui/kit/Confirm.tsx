import type { ComponentChildren, RefObject } from 'preact'
import { useId, useLayoutEffect, useRef } from 'preact/hooks'
import { Button } from './Button'
import { focusOn, nowhere } from './focus'
import { Paper } from './Paper'
import { Dots } from './State'

// Confirm asks, on paper under what it would take away, whether the person
// means it: what goes with it, the way to keep it, which takes the focus as
// it opens, and the last step, in red, while it can be taken. Escape keeps
// it, wherever the focus is in it. While the last step runs, the dots say so
// and nothing in it can be pressed, Keep included, since what runs is no
// longer the person's to keep: its buttons say they cannot be pressed rather
// than being disabled, which would drop the focus they hold.
export function Confirm({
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
    <Paper edge="danger" depth={2} class="confirm">
      <fieldset
        class="confirm-in"
        ref={box}
        aria-labelledby={said}
        aria-busy={busy}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          stay()
        }}
      >
        <p id={said}>{children}</p>
        <div class="actions">
          {busy && <Dots />}
          <Button data-safe aria-disabled={busy} onClick={stay}>
            Keep
          </Button>
          <Button kind="danger" aria-disabled={off} onClick={() => off || go()}>
            {yes}
          </Button>
        </div>
      </fieldset>
    </Paper>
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
