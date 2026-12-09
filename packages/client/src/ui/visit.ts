import { useContext, useLayoutEffect, useRef } from 'preact/hooks'
import { Leaving } from './kit/leave'

/** What an action the person began on a screen asks once it ends. */
export interface Visit {
  /** Whether the screen still shows: what it says of the action may show there. */
  shown(): boolean
  /** Whether the person is still where they began it, the screen showing at the same address: only then may it move them. */
  here(): boolean
}

// useVisit lets an action the person began on a screen tell, once it ends,
// whether its screen still shows and whether the person is still where they
// began it. A screen that leaves, as a sheet or a fold plays its way out,
// shows no longer. One that ends after they left moves them nowhere.
// Calling what it returns begins an action.
export function useVisit(): () => Visit {
  const mounted = useRef(true)
  const leaving = useRef(false)
  leaving.current = useContext(Leaving)
  useLayoutEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )
  return () => {
    const from = location.hash
    const shown = () => mounted.current && !leaving.current
    return { shown, here: () => shown() && location.hash === from }
  }
}
