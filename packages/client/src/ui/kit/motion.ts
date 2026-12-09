// What moves by script asks the system itself whether the person wants
// less of it, as CSS does by base.css; and takes its timing from the
// design's motion tokens, read where it moves. A class that names an
// animation plays it whole, each time it is played.

/** Whether the person asked the system for less motion: what script moves goes where it goes at once. */
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** How long a motion token (`--d-1`, `--d-2`, `--d-3`) says a move takes, in ms, as the build may write it in seconds. */
export const lasts = (el: Element, token: string) => {
  const time = getComputedStyle(el).getPropertyValue(token).trim()
  return Number.parseFloat(time) * (time.endsWith('ms') ? 1 : 1000)
}

/** The easing a motion token (`--ease`, `--ease-exit`) names. */
export const eases = (el: Element, token: string) => getComputedStyle(el).getPropertyValue(token).trim()

// play has an element play the animation a class of it names, from its
// start again where it still plays, and drops the class once it played.
export function play(el: Element | null | undefined, name: string) {
  if (!el) return
  el.classList.remove(name)
  void (el as HTMLElement).offsetWidth
  el.classList.add(name)
  const end = (e: Event) => {
    if (e.target !== el) return
    el.classList.remove(name)
    el.removeEventListener('animationend', end)
  }
  el.addEventListener('animationend', end)
}
