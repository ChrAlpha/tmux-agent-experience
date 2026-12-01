import { signal } from '@preact/signals'

// Whether the page has room for the sessions beside what the person opened:
// a tablet or a laptop, 840 px wide and 560 tall or more. A phone on its
// side is wide enough but too short: beside a list, a screen's bar and dock
// would leave its turns and its terminal no row, so it keeps one pane.
const query = typeof matchMedia === 'function' ? matchMedia('(min-width: 840px) and (min-height: 560px)') : null

export const wide = signal(!!query?.matches)

query?.addEventListener('change', (e) => {
  wide.value = e.matches
})
