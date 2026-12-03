import { effect } from '@preact/signals'
import type { Computer } from '../computer'
import { hash } from '../route'
import { computers, type Entry, labelOf, route, waits, whereIs } from '../store'
import { status } from '../view'
import { dismiss, say } from './kit/Snackbar'
import { wide } from './wide'

// What a session waits on the person for, as it began: the request it
// opened, or the turn it ended. A session that asks again, or ends another
// turn, waits anew.
const waitOf = ({ c, s }: Entry) =>
  `${c.name}\u0000${s.agent}\u0000${s.id}\u0000${s.state === 'blocked' ? (s.requests[0]?.id ?? s.since) : s.turn}`

// headsUp tells the person, in the page, when a session they are not looking
// at begins to wait on them while another screen than the list shows, and
// the list does not show beside it: one snackbar with the way to it. What
// waits as a computer's watch starts to deliver is what the page shows, not
// news. It uses none of the browser's notifications: the page has no push
// of its own (alerts are @tmag-notify's).
export function headsUp() {
  let known = new Set<string>()
  // The computers that delivered at the last look: what is new on them is news.
  let heard = new Set<Computer>()
  // The heads-up showing, and the session it tells of, which it leaves
  // once the person is there.
  let told: { id: number; at: string; session: string } | undefined
  effect(() => {
    const all = waits.value
    const r = route.value
    if (told && r.name === 'session' && r.at === told.at && r.id === told.session) {
      dismiss(told.id)
      told = undefined
    }
    const now = new Set<string>()
    let first: Entry | undefined
    for (const e of all) {
      const key = waitOf(e)
      now.add(key)
      if (known.has(key) || !heard.has(e.c)) continue
      if (r.name === 'session' && r.at === e.c.name && r.id === e.s.id) continue
      first ??= e
    }
    known = now
    heard = new Set(computers.value.filter((c) => c.live.value && c.loaded.value))
    // On the list, and beside it, the row itself is the news.
    if (!first || document.hidden || r.name === 'inbox' || wide.value) return
    const label = labelOf(first)
    const project = whereIs(first)?.name
    const name = label ? `${label}${project ? ` in ${project}` : ''}` : (project ?? first.s.id.slice(0, 8))
    const id = say(
      `${name} ${first.s.state === 'blocked' || first.s.kind === 'error' ? status(first.s) : 'is done'}`,
      false,
      {
        label: 'Open',
        href: hash({ name: 'session', at: first.c.name, id: first.s.id }),
      },
    )
    told = { id, at: first.c.name, session: first.s.id }
  })
}
