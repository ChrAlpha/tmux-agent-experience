import { useState } from 'preact/hooks'
import { outcome, type Verb } from '../../explain'

/** An action the person runs from a control: whether it is on its way, and why it failed. */
export interface Action {
  busy: boolean
  error: string
  /** Runs it, unless one is on its way; what it failed with is said in the person's words. */
  run(verb: Verb, go: () => Promise<unknown>): Promise<boolean>
  clear(): void
}

// useAction holds what one control runs: one at a time, its failure said in
// what the person can do about it, and nothing tried again by itself.
export function useAction(): Action {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return {
    busy,
    error,
    async run(verb, go) {
      if (busy) return false
      setBusy(true)
      setError('')
      try {
        await go()
        setBusy(false)
        return true
      } catch (e) {
        setError(outcome(e, verb))
        setBusy(false)
        return false
      }
    },
    clear: () => setError(''),
  }
}
