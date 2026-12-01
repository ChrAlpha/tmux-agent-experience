// Where the focus goes once what held it goes: a screen gives it on to
// what stays beside it, so that the keyboard and a screen reader keep their
// place.

// nowhere says whether the focus fell out of what the page shows, as it
// does when what held it goes.
export const nowhere = () => !document.activeElement || document.activeElement === document.body

// focusOn gives the focus to what shows, where it is on the screen.
export const focusOn = (el: Element | null | undefined) =>
  (el as HTMLElement | null | undefined)?.focus({ preventScroll: true })
