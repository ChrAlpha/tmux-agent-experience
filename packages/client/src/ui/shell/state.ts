import { signal } from '@preact/signals'
import { createContext } from 'preact'

/** Whether the person hid the list beside the stage, with [ or the stage's sidebar button. */
export const listHidden = signal(false)

/**
 * Whether a phone's page is leaving: still drawn as it slides away, but no
 * longer what the person looks at, so it takes no key and sees nothing.
 */
export const Leaving = createContext(false)
