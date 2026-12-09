import { type ComponentChildren, createContext } from 'preact'
import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { cls } from '../kit/cls'

/**
 * Whether what mounts now in the turns arrives as the person reads them:
 * what the person sent, what the session asks or wrote, what it answered,
 * coming in live. What shows with the page, a lens or the first read of
 * the turns is simply there, as is what a fold the person opens holds.
 */
export const Arrive = createContext<() => boolean>(() => false)

const never = () => false

// useArrival says whether what calls it arrived as it mounted, which then
// comes in (`is-in`: it fades in as it rises a little into place), and
// gives the way to say so of what mounts in it: what mounts with it comes
// in with it, and only what mounts in it later arrives on its own.
export function useArrival() {
  const live = useContext(Arrive)
  const [fresh] = useState(() => live())
  const drawn = useRef(false)
  useLayoutEffect(() => {
    drawn.current = true
  }, [])
  const within = useCallback(() => drawn.current && live(), [live])
  return { fresh, within }
}

// In is a part of the turns that comes in as it arrives, with what it holds.
export function In({ class: name, children }: { class?: string; children: ComponentChildren }) {
  const a = useArrival()
  return (
    <div class={cls(name, a.fresh && 'is-in')}>
      <Arrive.Provider value={a.within}>{children}</Arrive.Provider>
    </div>
  )
}

// Opened holds what a fold the person opens shows, which opens as a whole:
// nothing in it arrives on its own.
export const Opened = ({ children }: { children: ComponentChildren }) => (
  <Arrive.Provider value={never}>{children}</Arrive.Provider>
)
