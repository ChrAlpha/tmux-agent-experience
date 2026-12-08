import { signal } from '@preact/signals'

// What the page is drawn for. Its layout: beside a list of sessions, where
// the window has room for one, 840 px wide and 560 tall or more, as a
// laptop's or a tablet's; else one page at a time, as on a phone. A phone
// on its side is wide enough but too short: beside a list, a session's bars
// would leave its turns no row. And its density: a finger's, with 44 px
// targets and 16 px fields, where the pointer is coarse or the layout a
// phone's, whatever points at it. Both land on the document's root, as
// data-layout and data-density, for the styles.

const media = (q: string) => (typeof matchMedia === 'function' ? matchMedia(q) : null)
const roomy = media('(min-width: 840px) and (min-height: 560px)')
const finger = media('(pointer: coarse)')

/** Whether the page shows the list of sessions beside what the person opened. */
export const wide = signal(!!roomy?.matches)
/** Whether the page is drawn for a finger. */
export const coarse = signal(!!finger?.matches || !wide.value)

function mark() {
  wide.value = !!roomy?.matches
  coarse.value = !!finger?.matches || !wide.value
  const root = document.documentElement
  root.dataset.layout = wide.value ? 'desktop' : 'phone'
  root.dataset.density = coarse.value ? 'coarse' : 'fine'
}

// fitViewport keeps the page to the visual viewport, which a keyboard
// shrinks while the layout viewport stays, as browsers have it by default,
// so the bars stay on screen, and a tablet's keyboard never changes the
// layout under the field the person types in. A pinch zoom shrinks it too,
// and leaves the page as it was.
function fitViewport() {
  const v = window.visualViewport
  if (!v) return
  const follow = () => {
    if (Math.abs(v.scale - 1) > 0.01) return
    document.documentElement.style.setProperty('--app-height', `${v.height}px`)
    document.documentElement.style.setProperty('--app-top', `${v.offsetTop}px`)
  }
  v.addEventListener('resize', follow)
  v.addEventListener('scroll', follow)
  follow()
}

// frame marks the document for what it is drawn for, and keeps it so.
export function frame() {
  roomy?.addEventListener('change', mark)
  finger?.addEventListener('change', mark)
  mark()
  fitViewport()
}
