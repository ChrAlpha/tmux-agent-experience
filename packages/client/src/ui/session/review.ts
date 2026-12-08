import type { Computer } from '../../computer'
import { back, go, nextAfter } from '../../store'

// onward goes on from a session the person reviews to what waits next,
// rising in its place, or, after the last, back where the review began.
export function onward(c: Computer, id: string) {
  const next = nextAfter(c, id)
  if (next) go({ name: 'session', at: next.c.name, id: next.s.id }, { up: true })
  else back()
}
