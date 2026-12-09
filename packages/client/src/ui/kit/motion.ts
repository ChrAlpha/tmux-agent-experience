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
