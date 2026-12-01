import { useEffect, useState } from 'preact/hooks'
import { now } from '../../store'

// useSecond is the time, a second at a time while on and the page shows,
// for what counts the seconds it shows: a running turn's, a code's
// validity.
export function useSecond(on: boolean): number {
  const [at, setAt] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setAt(Date.now())
    const tick = setInterval(() => document.hidden || setAt(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [on])
  return Math.max(at, now.value)
}
