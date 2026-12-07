import { type ComponentChildren, createContext, type RefObject } from 'preact'
import { useContext, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { going } from '../../store'
import { Surface } from '../axiom'
import { BackButton } from './Button'
import { cls } from './cls'
import { useFrame } from './frame'
import { Snackbar } from './Snackbar'

// Screen is what the page shows at an address: a bar on top, what scrolls
// under it, and what stays at its foot, both lying over what scrolls, which
// passes beneath them. The bar shows its edge only while something lies
// beneath it. It comes in the way the person went to it, which it keeps
// for as long as it shows: what changes in it, as another tab or another
// session that waits, changes in place.
export function Screen({
  class: name,
  header,
  dock,
  children,
}: {
  class?: string
  header: ComponentChildren
  dock?: ComponentChildren
  children: ComponentChildren
}) {
  const frame = useFrame()
  const [enter] = useState(() => going.value)
  return (
    <div class={cls('screen', name)} ref={frame} data-enter={enter}>
      {header}
      {children}
      {dock !== undefined && (
        <Surface class="dock" layers="elevation acrylic">
          <div class="dock-in">{dock}</div>
        </Surface>
      )}
      <Snackbar />
    </div>
  )
}

// useEdges marks the screen of a scroller while content lies beneath its
// bar, and while content lies under its dock, so that the bar shows its edge
// and the dock its shadow only then: as it scrolls, and as what it holds
// grows or shrinks.
export function useEdges(scroller: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = scroller.current
    const screen = el?.parentElement
    if (!el || !screen) return
    const check = () => {
      screen.classList.toggle('beneath', el.scrollTop > 0)
      screen.classList.toggle('under', el.scrollHeight - el.scrollTop - el.clientHeight > 1)
    }
    const sizes = new ResizeObserver(check)
    sizes.observe(el)
    for (const child of el.children) sizes.observe(child)
    const kids = new MutationObserver(() => {
      for (const child of el.children) sizes.observe(child)
      check()
    })
    kids.observe(el, { childList: true })
    el.addEventListener('scroll', check, { passive: true })
    check()
    return () => {
      sizes.disconnect()
      kids.disconnect()
      el.removeEventListener('scroll', check)
    }
  }, [scroller])
}

// Scroll is what scrolls on a screen that keeps no place at its end.
export function Scroll({ children }: { children: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null)
  useEdges(ref)
  return (
    <main class="scroll" ref={ref}>
      {children}
    </main>
  )
}

/**
 * What holds for the whole page, as a computer that does not answer, for
 * the bar of the screen that shows it: the one screen on a phone, the
 * list's beside what the person opened.
 */
export const Strips = createContext<ComponentChildren>(null)

// Masthead is the bar of a screen the page opens on, acrylic over what
// scrolls: what the screen is, with what may be done there, on the bar's
// row, and what holds for the whole page under it.
export function Masthead({ actions, children }: { actions?: ComponentChildren; children: ComponentChildren }) {
  const strips = useContext(Strips)
  return (
    <Surface class="bar-top" layers="acrylic">
      <header class="head">
        <div class="head-row">
          <div class="masthead-title">{children}</div>
          {actions && <div class="actions-top">{actions}</div>}
        </div>
        {strips}
      </header>
    </Surface>
  )
}

// Header is the bar a screen opens with, acrylic over what scrolls: the way
// back, what the screen shows, a line about it, what the person may do
// there, what holds for the whole page, and what they choose between under
// it.
export function Header({
  title,
  meta,
  children,
  actions,
  below,
  up = true,
}: {
  title: ComponentChildren
  meta?: ComponentChildren
  children?: ComponentChildren
  actions?: ComponentChildren
  below?: ComponentChildren
  up?: boolean
}) {
  const strips = useContext(Strips)
  return (
    <Surface class="bar-top" layers="acrylic">
      <header class="head">
        <div class="head-row">
          {up && <BackButton />}
          <div class="what">
            <h1 class="name">{title}</h1>
            {meta && <div class="meta">{meta}</div>}
            {children}
          </div>
          {actions && <div class="actions-top">{actions}</div>}
        </div>
        {strips}
        {below}
      </header>
    </Surface>
  )
}
